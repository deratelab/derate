/// 串口通讯命令
///
/// 架构：后台读线程 + 环形缓冲 + 事件推送
/// - 打开串口时 spawn 命名读线程，持续把数据写入环形缓冲，并通过 `serial-data` 事件通知前端；
/// - `read_serial_data` 仅从缓冲取数，不在主线程做任何 I/O；
/// - 阻塞 I/O 与连接锁通过 spawn_blocking 执行，不占用 UI 或 tokio worker；
/// - 写操作使用独立写句柄，不长期占用 connection 锁；
/// - 读线程仅在「通知标志 false→true」时 emit 一次 `serial-data`，drain 时复位，实现事件节流。
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use tauri::{Emitter, EventTarget, State};

use crate::desktop::{is_main_window, MAIN_WINDOW};

// Stable IPC error codes only. Driver descriptions can contain private device paths.
fn io_error_code(kind: std::io::ErrorKind, fallback: &'static str) -> &'static str {
    use std::io::ErrorKind::*;
    match kind {
        PermissionDenied => "serial-permission-denied",
        ResourceBusy => "serial-device-busy",
        NotFound => "serial-device-unavailable",
        NotConnected | BrokenPipe | ConnectionReset | ConnectionAborted | UnexpectedEof => {
            "serial-device-disconnected"
        }
        InvalidInput => "serial-parameter-invalid",
        TimedOut => "serial-timeout",
        _ => fallback,
    }
}

fn port_error_code(error: serialport::Error, fallback: &'static str) -> String {
    match error.kind() {
        // NoDevice covers both unplugged and occupied ports; do not guess which.
        serialport::ErrorKind::NoDevice => "serial-device-unavailable",
        serialport::ErrorKind::InvalidInput => "serial-parameter-invalid",
        serialport::ErrorKind::Io(kind) => io_error_code(kind, fallback),
        _ => fallback,
    }
    .into()
}

async fn serial_task<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "serial-task-failed".to_string())?
}

// 1,000 records, 64 KiB drained per record, up to 3x UTF-8/hex representation plus headers.
const MAX_SERIAL_LOG_BYTES: usize = 200 * 1024 * 1024;

/// 单次发送最大字节数（与前端输入框 maxlength 对齐）
const MAX_SEND_BYTES: usize = 4096;

/// 环形缓冲：固定容量，写满后丢弃最旧字节（并计数）
pub struct SerialBuffer {
    data: VecDeque<u8>,
    capacity: usize,
    /// 溢出丢弃的字节计数（push_bytes 触发 pop_front 时累加）
    overflow: AtomicUsize,
}

impl SerialBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            data: VecDeque::with_capacity(capacity),
            capacity,
            overflow: AtomicUsize::new(0),
        }
    }

    /// 写入字节，超出容量时丢弃最旧数据并累加溢出计数
    pub fn push_bytes(&mut self, bytes: &[u8]) {
        for b in bytes {
            if self.data.len() >= self.capacity {
                self.data.pop_front();
                self.overflow.fetch_add(1, Ordering::Relaxed);
            }
            self.data.push_back(*b);
        }
    }

    /// 取走全部缓冲数据
    pub fn take_all(&mut self) -> Vec<u8> {
        self.data.drain(..).collect()
    }

    /// 读取并清零溢出计数（与 take_all 在同一个锁内调用）
    pub fn take_overflow(&self) -> usize {
        self.overflow.swap(0, Ordering::Relaxed)
    }
}

/// 串口连接状态
pub struct SerialConnection {
    session_id: String,
    /// 写句柄：send 时 clone Arc 后在 connection 锁外做阻塞写
    writer: Arc<Mutex<Box<dyn std::io::Write + Send>>>,
    /// 读线程写入的环形缓冲
    pub buffer: Arc<Mutex<SerialBuffer>>,
    /// 停止读线程标志（close / 换端口时置位）
    pub stop: Arc<AtomicBool>,
    /// 数据通知标志：false→true 时读线程才 emit `serial-data`；drain 后复位
    pub notify: Arc<AtomicBool>,
    /// Remember terminal errors even if they happen before the WebView subscribes.
    reader_error: Arc<Mutex<Option<String>>>,
    /// 不完整 UTF-8 尾字节（跨 drain 保留）
    pub utf8_tail: Vec<u8>,
    /// 读线程退出通知接收端（用于带超时的 join）
    pub reader_done: Option<mpsc::Receiver<()>>,
    /// 读线程句柄（close/open 时 join）
    pub reader: Option<std::thread::JoinHandle<()>>,
}

impl Drop for SerialConnection {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

impl SerialConnection {
    // Only write_connection clones writer, under the connection mutex. A clone
    // therefore means a queued or executing write still holds the native handle.
    fn ensure_writer_idle(&self) -> Result<(), String> {
        if Arc::strong_count(&self.writer) > 1 {
            Err("serial-write-busy".into())
        } else {
            Ok(())
        }
    }

    /// 停止读线程并等待其退出（读超时 10ms，正常 ≤10ms 退出；1s 为兜底超时）
    fn stop_reader(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(rx) = self.reader_done.take() {
            if rx
                .recv_timeout(std::time::Duration::from_millis(1000))
                .is_ok()
            {
                // 读线程已退出，join 立即返回回收线程资源
                if let Some(handle) = self.reader.take() {
                    let _ = handle.join();
                }
            }
            // 超时兜底：不再阻塞，句柄随连接 Drop 而 detach
        }
    }
}

/// 串口连接状态（无连接时为 None）
#[derive(Clone, Default)]
pub struct SerialState {
    connection: Arc<Mutex<Option<SerialConnection>>>,
    main_closed: Arc<AtomicBool>,
}

impl SerialState {
    fn replace_connection(
        &self,
        open: impl FnOnce() -> Result<SerialConnection, String>,
    ) -> Result<(), String> {
        let mut current = self
            .connection
            .lock()
            .map_err(|_| "serial-state-unavailable".to_string())?;
        self.ensure_main_live()?;
        if let Some(old) = current.as_ref() {
            old.ensure_writer_idle()?;
        }
        if let Some(mut old) = current.take() {
            old.stop_reader();
        }
        self.ensure_main_live()?;
        let mut next = open()?;
        if let Err(error) = self.ensure_main_live() {
            next.stop_reader();
            return Err(error);
        }
        *current = Some(next);
        Ok(())
    }

    fn ensure_main_live(&self) -> Result<(), String> {
        if self.main_closed.load(Ordering::Acquire) {
            Err("window-denied".into())
        } else {
            Ok(())
        }
    }

    fn close_connection(&self, session_id: Option<&str>) -> Result<bool, String> {
        let mut current = self
            .connection
            .lock()
            .map_err(|_| "serial-state-unavailable".to_string())?;
        if session_id.is_some_and(|id| current.as_ref().is_none_or(|conn| conn.session_id != id)) {
            return Ok(false);
        }
        // Explicit close must not report release while a write still pins the
        // driver handle. A destroyed window has no retry UI: stop its reader
        // and revoke ownership; the write task drops its own handle on exit.
        if session_id.is_some() {
            if let Some(conn) = current.as_ref() {
                conn.ensure_writer_idle()?;
            }
        }
        let Some(mut conn) = current.take() else {
            return Ok(false);
        };
        conn.stop_reader();
        Ok(true)
    }

    fn read_connection(&self, session_id: &str) -> Result<SerialReadResult, String> {
        let mut conn_guard = self
            .connection
            .lock()
            .map_err(|_| "serial-state-unavailable".to_string())?;
        if let Some(conn) = conn_guard
            .as_mut()
            .filter(|conn| conn.session_id == session_id)
        {
            if let Some(code) = conn
                .reader_error
                .lock()
                .map_err(|_| "serial-state-unavailable".to_string())?
                .as_ref()
            {
                return Err(code.clone());
            }
            // 取原始字节与溢出计数，并在同一 buffer 锁内复位通知标志
            let (raw_bytes, overflow) = {
                let mut buffer = conn
                    .buffer
                    .lock()
                    .map_err(|_| "serial-state-unavailable".to_string())?;
                let overflow = buffer.take_overflow();
                let raw = buffer.take_all();
                // 与 take_all 同锁复位，避免与读线程「push_bytes + swap(true)」竞态
                conn.notify.store(false, Ordering::Release);
                (raw, overflow)
            };

            // 拼接上一轮不完整尾字节后解码（仅保留合法不完整 UTF-8 前缀，非法字节立即消费）。
            // hex 基于「实际消费」的全部原始字节，确保 HEX 模式下每个字节恰好显示一次（Bug 修复）
            let (text, hex, new_tail) = decode_read_chunk(&conn.utf8_tail, &raw_bytes);
            conn.utf8_tail = new_tail;

            Ok(SerialReadResult {
                text,
                hex,
                overflow,
            })
        } else {
            Err("serial-not-open".to_string())
        }
    }

    fn write_connection(&self, session_id: &str, bytes: &[u8]) -> Result<String, String> {
        self.ensure_main_live()?;
        // 取写句柄：仅在 connection 锁内 clone Arc，随后释放锁再做阻塞写
        let (writer, stop) = {
            let conn_guard = self
                .connection
                .lock()
                .map_err(|_| "serial-state-unavailable".to_string())?;
            match conn_guard
                .as_ref()
                .filter(|conn| conn.session_id == session_id)
            {
                Some(conn) => (conn.writer.clone(), conn.stop.clone()),
                None => return Err("serial-not-open".to_string()),
            }
        };

        let mut writer_guard = writer
            .lock()
            .map_err(|_| "serial-state-unavailable".to_string())?;
        self.ensure_main_live()?;
        if stop.load(Ordering::Acquire) {
            return Err("serial-not-open".to_string());
        }
        write_serial_payload(&mut *writer_guard, bytes)
    }

    fn mark_main_destroyed(&self, label: &str) -> bool {
        window_allowed(label).is_ok() && !self.main_closed.swap(true, Ordering::AcqRel)
    }

    pub(crate) fn on_window_destroyed(&self, label: &str) {
        if !self.mark_main_destroyed(label) {
            return;
        }
        let state = self.clone();
        // The window callback must never wait on an open operation or join a reader.
        tauri::async_runtime::spawn_blocking(move || {
            let _ = state.close_connection(None);
        });
    }
}

fn window_allowed(label: &str) -> Result<(), String> {
    if is_main_window(label) {
        Ok(())
    } else {
        Err("window-denied".into())
    }
}

/// 串口信息
#[derive(Debug, Serialize, Clone)]
pub struct SerialPortInfo {
    pub port_name: String,
    pub description: String,
}

/// 单次读取结果：同时返回文本与 Hex，前端按显示模式切换
#[derive(Debug, Serialize)]
pub struct SerialReadResult {
    pub text: String,
    pub hex: String,
    /// 本 drain 周期内被环形缓冲丢弃的字节数（>0 表示发生溢出，前端可提示）
    pub overflow: usize,
}

/// 校验波特率（防守：0 无意义）
fn validate_baud_rate(baud_rate: u32) -> Result<(), String> {
    if baud_rate == 0 {
        return Err("serial-baud-invalid".to_string());
    }
    Ok(())
}

/// 解析校验位字符串
fn parse_parity(value: &str) -> Result<serialport::Parity, String> {
    match value {
        "none" => Ok(serialport::Parity::None),
        "odd" => Ok(serialport::Parity::Odd),
        "even" => Ok(serialport::Parity::Even),
        _ => Err("serial-parity-invalid".into()),
    }
}

/// 将字节序列格式化为大写 Hex 字符串（空格分隔）
fn to_hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{:02X}", b))
        .collect::<Vec<_>>()
        .join(" ")
}

/// 解析 Hex 字符串（允许空格 / 逗号 / 0x 前缀 / 大小写）为字节序列
fn parse_hex(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: String = input
        .replace(',', "")
        .split_whitespace()
        .flat_map(|tok| tok.strip_prefix("0x").unwrap_or(tok).chars())
        .collect();
    if cleaned.is_empty() {
        return Err("serial-hex-empty".to_string());
    }
    if !cleaned.len().is_multiple_of(2) {
        return Err("serial-hex-odd-length".to_string());
    }
    if !cleaned.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("serial-hex-invalid".to_string());
    }
    let bytes = cleaned
        .as_bytes()
        .chunks(2)
        .map(|pair| {
            let s = std::str::from_utf8(pair).expect("ascii hex pair");
            u8::from_str_radix(s, 16).expect("validated hex pair")
        })
        .collect::<Vec<u8>>();
    Ok(bytes)
}

/// 判断 `bytes[pos..]` 是否为「被截断的合法 UTF-8 多字节序列前缀」。
///
/// 即：`bytes[pos]` 是合法引导字节（C2-F4），后续已有字节均为 continuation（80-BF），
/// 且序列尚未完整（可用字节数 < 该引导字节对应的总字节数）。
/// 非法字节（如单独 0xAA、无引导的 0x80-0xBF、C0/C1/F5-FF 等）一律返回 false。
fn is_incomplete_utf8_prefix(bytes: &[u8], pos: usize) -> bool {
    let b0 = bytes[pos];
    let expected = match b0 {
        0xC2..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF4 => 4,
        _ => return false,
    };
    let available = bytes.len() - pos;
    if available >= expected {
        // 序列完整（或后续还有更多字节），不属于「不完整前缀」；
        // 完整序列是否合法由 from_utf8 / from_utf8_lossy 处理。
        return false;
    }
    bytes[pos + 1..].iter().all(|&b| (0x80..=0xBF).contains(&b))
}

/// 返回尾部可保留为「不完整 UTF-8 多字节序列前缀」的字节数（0-3）。
///
/// 从末尾向前最多检查 3 个起始位置（UTF-8 最长 4 字节，截断前缀至多 3 字节）；
/// 找到最靠前（最长）的合法不完整前缀即返回其长度，否则返回 0。
fn incomplete_utf8_suffix_len(bytes: &[u8]) -> usize {
    let n = bytes.len();
    if n == 0 {
        return 0;
    }
    let start = n.saturating_sub(3);
    for i in (start..n).rev() {
        if is_incomplete_utf8_prefix(bytes, i) {
            return n - i;
        }
    }
    0
}

/// 解码字节为 UTF-8 文本，仅保留「可能是合法 UTF-8 多字节序列前缀」的不完整尾字节。
///
/// 返回 `(有效文本, 待保留尾字节)`。
/// - **非法字节不会被扣留**：如单独 0xAA / 无引导的 0x80-0xBF / 非法引导字节等立即消费，
///   ASCII 模式下以 U+FFFD 替换展示（绝不 panic），HEX 模式下由调用方基于实际消费字节完整展示。
/// - 仅当末尾存在「被截断的合法多字节序列前缀」（如 E4 B8 缺 1 字节）时才保留，
///   避免多字节字符被两次 drain 切开后产生 `�`。
fn decode_utf8_preserving_tail(bytes: &[u8]) -> (String, Vec<u8>) {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), Vec::new());
    }
    let tail_len = incomplete_utf8_suffix_len(bytes);
    let consumed = &bytes[..bytes.len() - tail_len];
    // 消费部分中若仍有非法字节（如 0xAA 夹在合法文本之间），用 U+FFFD 替换，绝不 panic
    let text = String::from_utf8_lossy(consumed).into_owned();
    let tail = bytes[bytes.len() - tail_len..].to_vec();
    (text, tail)
}

/// 拼接上一轮尾字节并解码，返回 `(text, hex, 新尾字节)`。
///
/// 供 `read_serial_data` 使用，也是单元测试的入口：
/// - `hex` 基于「实际消费」的全部原始字节（不含被扣留的合法不完整 UTF-8 前缀），
///   保证 HEX 模式下每个字节恰好显示一次、零丢失；
/// - `text` 为安全解码文本（非法字节以 U+FFFD 替换，不 panic、不无限累积 tail）。
fn decode_read_chunk(tail: &[u8], raw_bytes: &[u8]) -> (String, String, Vec<u8>) {
    let mut input = tail.to_vec();
    input.extend_from_slice(raw_bytes);
    let (text, new_tail) = decode_utf8_preserving_tail(&input);
    let consumed = &input[..input.len() - new_tail.len()];
    (text, to_hex(consumed), new_tail)
}

/// 读线程退出守卫：确保线程退出（含 panic 展开）时通知等待方
struct ReaderExitGuard {
    tx: Option<mpsc::Sender<()>>,
}

impl Drop for ReaderExitGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(());
        }
    }
}

/// 后台读循环：阻塞读 → 环形缓冲 → 节流 emit `serial-data`
///
/// 读线程 panic 会被捕获并 emit `serial-error`，前端可感知。
enum ReaderEvent {
    Data,
    Error(String),
}

fn run_reader_loop(
    reader: &mut impl std::io::Read,
    buffer: &Mutex<SerialBuffer>,
    stop: &AtomicBool,
    notify: &AtomicBool,
    emit: impl Fn(ReaderEvent),
) {
    let emit_if_running = |event| {
        if !stop.load(Ordering::Acquire) {
            emit(event);
        }
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut chunk = [0u8; 1024];
        while !stop.load(Ordering::Acquire) {
            let read = reader.read(&mut chunk);
            if stop.load(Ordering::Acquire) {
                break;
            }
            match read {
                Ok(0) => std::thread::sleep(std::time::Duration::from_millis(5)),
                Ok(n) => {
                    let should_emit = match buffer.lock() {
                        Ok(mut buf) => {
                            buf.push_bytes(&chunk[..n]);
                            !notify.swap(true, Ordering::AcqRel)
                        }
                        Err(_) => {
                            emit_if_running(ReaderEvent::Error("serial-state-unavailable".into()));
                            break;
                        }
                    };
                    if should_emit {
                        emit_if_running(ReaderEvent::Data);
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => {
                    emit_if_running(ReaderEvent::Error(
                        io_error_code(e.kind(), "serial-read-failed").into(),
                    ));
                    break;
                }
            }
        }
    }));
    if result.is_err() {
        emit_if_running(ReaderEvent::Error("serial-reader-failed".into()));
    }
}

type ReaderThread = (std::thread::JoinHandle<()>, mpsc::Receiver<()>);

fn spawn_reader(
    spawn: impl FnOnce(Box<dyn FnOnce() + Send>) -> std::io::Result<std::thread::JoinHandle<()>>,
    run: impl FnOnce() + Send + 'static,
) -> Result<ReaderThread, String> {
    let (tx, rx) = mpsc::channel();
    let job = Box::new(move || {
        let _guard = ReaderExitGuard { tx: Some(tx) };
        run();
    });
    spawn(job)
        .map(|handle| (handle, rx))
        .map_err(|_| "serial-reader-start-failed".into())
}

fn start_connection(
    session_id: &str,
    mut reader: impl std::io::Read + Send + 'static,
    writer: impl std::io::Write + Send + 'static,
    emit: impl Fn(ReaderEvent) + Send + 'static,
) -> Result<SerialConnection, String> {
    let buffer = Arc::new(Mutex::new(SerialBuffer::new(64 * 1024)));
    let stop = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(AtomicBool::new(false));
    let reader_error = Arc::new(Mutex::new(None));
    let (reader_handle, reader_done) = {
        let (buffer, stop, notify) = (buffer.clone(), stop.clone(), notify.clone());
        let reader_error = reader_error.clone();
        spawn_reader(
            |job| {
                std::thread::Builder::new()
                    .name("serial-reader".into())
                    .spawn(job)
            },
            move || {
                run_reader_loop(&mut reader, &buffer, &stop, &notify, |event| {
                    if let ReaderEvent::Error(ref code) = event {
                        // This mutex has one writer and contains only an owned code.
                        // Record before emitting so initial drain can recover a missed event.
                        if let Ok(mut terminal) = reader_error.lock() {
                            *terminal = Some(code.clone());
                        }
                    }
                    emit(event);
                })
            },
        )?
    };
    Ok(SerialConnection {
        session_id: session_id.into(),
        writer: Arc::new(Mutex::new(Box::new(writer))),
        buffer,
        stop,
        notify,
        reader_error,
        utf8_tail: Vec::new(),
        reader_done: Some(reader_done),
        reader: Some(reader_handle),
    })
}

/// 扫描系统中可用的串口
#[tauri::command]
pub async fn scan_serial_ports(
    window: tauri::WebviewWindow,
) -> Result<Vec<SerialPortInfo>, String> {
    window_allowed(window.label())?;
    serial_task(move || {
        let ports =
            serialport::available_ports().map_err(|e| port_error_code(e, "serial-scan-failed"))?;

        let result: Vec<SerialPortInfo> = ports
            .into_iter()
            .map(|p| SerialPortInfo {
                port_name: p.port_name,
                description: format!("{:?}", p.port_type),
            })
            .collect();

        Ok(result)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialOpenConfig {
    port_name: String,
    baud_rate: u32,
    data_bits: Option<u8>,
    stop_bits: Option<u8>,
    parity: Option<String>,
}

/// 打开指定串口（数据位/停止位/校验位缺省 8/N/1），并启动后台读线程
#[tauri::command]
pub async fn open_serial_port(
    window: tauri::WebviewWindow,
    state: State<'_, SerialState>,
    session_id: String,
    config: SerialOpenConfig,
) -> Result<String, String> {
    window_allowed(window.label())?;
    let SerialOpenConfig {
        port_name,
        baud_rate,
        data_bits,
        stop_bits,
        parity,
    } = config;
    validate_baud_rate(baud_rate)?;
    let parity = parse_parity(parity.as_deref().unwrap_or("none"))?;
    let data_bits: serialport::DataBits = data_bits
        .unwrap_or(8)
        .try_into()
        .map_err(|_| "serial-data-bits-invalid".to_string())?;
    let stop_bits: serialport::StopBits = stop_bits
        .unwrap_or(1)
        .try_into()
        .map_err(|_| "serial-stop-bits-invalid".to_string())?;

    let state = (*state).clone();
    serial_task(move || {
        let main_closed = state.main_closed.clone();
        state.replace_connection(|| {
            let port = serialport::new(&port_name, baud_rate)
                .data_bits(data_bits)
                .stop_bits(stop_bits)
                .parity(parity)
                .timeout(std::time::Duration::from_millis(10))
                .open()
                .map_err(|e| port_error_code(e, "serial-open-failed"))?;
            let reader = port
                .try_clone()
                .map_err(|e| port_error_code(e, "serial-reader-start-failed"))?;
            let event_session = session_id.clone();
            start_connection(&session_id, reader, port, move |event| {
                if main_closed.load(Ordering::Acquire) {
                    return;
                }
                let target = EventTarget::webview_window(MAIN_WINDOW);
                match event {
                    ReaderEvent::Data => {
                        let _ = window.emit_to(target, "serial-data", &event_session);
                    }
                    ReaderEvent::Error(error) => {
                        let _ = window.emit_to(target, "serial-error", (&event_session, error));
                    }
                }
            })
        })?;
        Ok(format!("串口 {port_name} 已打开 (波特率: {baud_rate})"))
    })
    .await
}

/// 关闭当前串口
#[tauri::command]
pub async fn close_serial_port(
    window: tauri::WebviewWindow,
    state: State<'_, SerialState>,
    session_id: String,
) -> Result<String, String> {
    window_allowed(window.label())?;
    let state = (*state).clone();
    serial_task(move || {
        if state.close_connection(Some(&session_id))? {
            Ok("串口已关闭".to_string())
        } else {
            Err("serial-not-open".to_string())
        }
    })
    .await
}

/// 发送数据到串口（UTF-8 文本；hex=true 时 data 视为 Hex 字符串，解析为原始字节）
/// spawn_blocking：阻塞写不占用 tokio worker；
/// 仅短暂持有 connection 锁以 clone 写句柄，随后在锁外阻塞写。
#[tauri::command]
pub async fn send_serial_data(
    window: tauri::WebviewWindow,
    state: State<'_, SerialState>,
    session_id: String,
    data: String,
    hex: Option<bool>,
) -> Result<String, String> {
    window_allowed(window.label())?;
    let bytes = if hex.unwrap_or(false) {
        parse_hex(&data)?
    } else {
        data.into_bytes()
    };
    if bytes.is_empty() {
        return Err("serial-send-empty".to_string());
    }
    if bytes.len() > MAX_SEND_BYTES {
        return Err("serial-send-budget".to_string());
    }

    let state = (*state).clone();
    serial_task(move || state.write_connection(&session_id, &bytes)).await
}

fn write_serial_payload(writer: &mut impl std::io::Write, bytes: &[u8]) -> Result<String, String> {
    writer
        .write_all(bytes)
        .map_err(|e| io_error_code(e.kind(), "serial-write-failed").to_string())?;
    Ok(format!("已发送 {} 字节", bytes.len()))
}

/// 从环形缓冲取数据（无 I/O，主线程安全）
#[tauri::command]
pub async fn read_serial_data(
    window: tauri::WebviewWindow,
    state: State<'_, SerialState>,
    session_id: String,
) -> Result<SerialReadResult, String> {
    window_allowed(window.label())?;
    let state = (*state).clone();
    serial_task(move || state.read_connection(&session_id)).await
}

fn check_serial_log_size(bytes: usize) -> Result<(), String> {
    if bytes > MAX_SERIAL_LOG_BYTES {
        Err("serial-log-budget".into())
    } else {
        Ok(())
    }
}

fn write_serial_log(path: &std::path::Path, content: &str) -> Result<String, String> {
    check_serial_log_size(content.len())?;
    let filename = path
        .file_name()
        .ok_or("serial-log-name-invalid")?
        .to_string_lossy()
        .into_owned();
    super::atomic_write(path, content.as_bytes()).map_err(|_| "serial-log-write-failed")?;
    // Never expose the selected directory or the OS error path to the WebView.
    Ok(filename)
}

/// 保存串口日志为 .txt（系统原生「另存为」对话框，用户自定义路径与文件名）
///
/// 使用 `rfd` 原生文件对话框（无需插件/权限注册），在异步线程池运行避免阻塞 UI；
/// 用户取消时返回 `Ok(None)`（前端提示「已取消」而非报错）。
#[tauri::command]
pub async fn save_serial_log(
    window: tauri::WebviewWindow,
    content: String,
    default_name: String,
) -> Result<Option<String>, String> {
    window_allowed(window.label())?;
    check_serial_log_size(content.len())?;
    let default_name = if default_name.trim().is_empty()
        || std::path::Path::new(&default_name)
            .file_name()
            .and_then(|name| name.to_str())
            != Some(default_name.as_str())
    {
        "serial-log.txt".to_string()
    } else {
        default_name
    };
    serial_task(move || {
        let picked = rfd::FileDialog::new()
            .set_file_name(&default_name)
            .add_filter("Text", &["txt"])
            .save_file();

        let Some(path) = picked else {
            // 用户取消，不算错误
            return Ok(None);
        };

        write_serial_log(&path, &content).map(Some)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serial_log_export_budget_and_result_do_not_disclose_directory() {
        assert!(check_serial_log_size(MAX_SERIAL_LOG_BYTES).is_ok());
        assert_eq!(
            check_serial_log_size(MAX_SERIAL_LOG_BYTES + 1).unwrap_err(),
            "serial-log-budget"
        );
        let root =
            std::env::temp_dir().join(format!("derate-private-serial-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("record.txt");
        std::fs::write(&path, b"old").unwrap();
        assert_eq!(write_serial_log(&path, "温度").unwrap(), "record.txt");
        assert_eq!(std::fs::read(&path).unwrap(), "温度".as_bytes());
        let err = write_serial_log(&root.join("absent").join("record.txt"), "text").unwrap_err();
        assert_eq!(err, "serial-log-write-failed");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn serial_commands_are_main_window_only() {
        assert!(window_allowed("main").is_ok());
        for label in ["secondary", "other-webview", "", "main-other"] {
            assert_eq!(window_allowed(label).unwrap_err(), "window-denied");
        }
    }

    struct ChannelReader(mpsc::Receiver<std::io::Result<u8>>);

    impl std::io::Read for ChannelReader {
        fn read(&mut self, data: &mut [u8]) -> std::io::Result<usize> {
            match self.0.recv_timeout(std::time::Duration::from_millis(10)) {
                Ok(Ok(byte)) => {
                    data[0] = byte;
                    Ok(1)
                }
                Ok(Err(error)) => Err(error),
                Err(_) => Err(std::io::ErrorKind::TimedOut.into()),
            }
        }
    }

    #[test]
    fn blocking_task_panic_is_a_safe_code_and_next_task_can_run() {
        let result = tauri::async_runtime::block_on(serial_task::<()>(|| {
            panic!("injected task panic at /private/device/path")
        }));
        assert_eq!(result.unwrap_err(), "serial-task-failed");
        let result = tauri::async_runtime::block_on(serial_task(|| Ok(42)));
        assert_eq!(result.unwrap(), 42);
    }

    #[test]
    fn driver_errors_never_disclose_descriptions_and_keep_reliable_causes() {
        use serialport::ErrorKind as PortKind;
        use std::io::ErrorKind as IoKind;
        for (kind, expected) in [
            (PortKind::NoDevice, "serial-device-unavailable"),
            (PortKind::InvalidInput, "serial-parameter-invalid"),
            (
                PortKind::Io(IoKind::PermissionDenied),
                "serial-permission-denied",
            ),
            (PortKind::Io(IoKind::ResourceBusy), "serial-device-busy"),
            (
                PortKind::Io(IoKind::NotConnected),
                "serial-device-disconnected",
            ),
            (PortKind::Io(IoKind::TimedOut), "serial-timeout"),
            (PortKind::Unknown, "serial-open-failed"),
        ] {
            let error = serialport::Error::new(kind, "driver error /private/device/path");
            assert_eq!(port_error_code(error, "serial-open-failed"), expected);
        }
    }

    #[test]
    fn real_reader_error_and_panic_report_safe_terminal_events() {
        struct PanicReader;
        impl std::io::Read for PanicReader {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                panic!("injected reader panic at /private/device/path")
            }
        }
        let (events, observed) = mpsc::channel();
        let mut connection =
            start_connection("panic", PanicReader, std::io::sink(), move |event| {
                let _ = events.send(event);
            })
            .unwrap();
        match observed
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap()
        {
            ReaderEvent::Error(code) => assert_eq!(code, "serial-reader-failed"),
            ReaderEvent::Data => panic!("expected terminal reader error"),
        }
        connection.stop_reader();
        assert!(connection.reader.is_none());
        assert!(observed.try_recv().is_err());

        let (send, receive) = mpsc::channel();
        let (events, observed) = mpsc::channel();
        let mut connection = start_connection(
            "first",
            ChannelReader(receive),
            std::io::sink(),
            move |event| {
                let _ = events.send(event);
            },
        )
        .unwrap();
        send.send(Err(std::io::Error::new(
            std::io::ErrorKind::NotConnected,
            "/private/device/path",
        )))
        .unwrap();
        match observed
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap()
        {
            ReaderEvent::Error(code) => assert_eq!(code, "serial-device-disconnected"),
            ReaderEvent::Data => panic!("expected terminal read error"),
        }
        connection.stop_reader();
        assert!(connection.reader.is_none());
        assert!(send.send(Ok(b'X')).is_err());
        assert!(observed.try_recv().is_err());
    }

    #[test]
    fn read_drain_recovers_terminal_error_emitted_before_listener_registration() {
        let state = SerialState::default();
        let (send, receive) = mpsc::channel();
        let (emitted, observed) = mpsc::channel();
        // The error goes to a native event sink without any WebView listener.
        state
            .replace_connection(|| {
                start_connection(
                    "first",
                    ChannelReader(receive),
                    std::io::sink(),
                    move |event| {
                        let _ = emitted.send(event);
                    },
                )
            })
            .unwrap();
        send.send(Err(std::io::Error::new(
            std::io::ErrorKind::NotConnected,
            "/private/device/path",
        )))
        .unwrap();
        assert!(matches!(
            observed.recv_timeout(std::time::Duration::from_secs(3)).unwrap(),
            ReaderEvent::Error(code) if code == "serial-device-disconnected"
        ));
        // Initial IPC drain must fail even though the WebView missed the event.
        assert_eq!(
            state.read_connection("first").unwrap_err(),
            "serial-device-disconnected"
        );
        assert!(state.close_connection(None).unwrap());
        assert_eq!(
            state.read_connection("first").unwrap_err(),
            "serial-not-open"
        );

        let (send, receive) = mpsc::channel();
        let (events, observed) = mpsc::channel();
        state
            .replace_connection(|| {
                start_connection(
                    "new",
                    ChannelReader(receive),
                    std::io::sink(),
                    move |event| {
                        let _ = events.send(event);
                    },
                )
            })
            .unwrap();
        send.send(Ok(b'B')).unwrap();
        assert!(matches!(
            observed
                .recv_timeout(std::time::Duration::from_secs(3))
                .unwrap(),
            ReaderEvent::Data
        ));
        let read = state.read_connection("new").unwrap();
        assert_eq!(read.text, "B");
        assert_eq!(read.hex, "42");
        assert_eq!(read.overflow, 0);
        assert!(state.close_connection(None).unwrap());
    }

    #[test]
    fn delayed_io_and_close_cannot_access_replacement_connection() {
        #[derive(Clone, Default)]
        struct Capture(Arc<Mutex<Vec<u8>>>);
        impl std::io::Write for Capture {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let state = SerialState::default();
        let (old_send, old_receive) = mpsc::channel();
        state
            .replace_connection(|| {
                start_connection(
                    "old",
                    ChannelReader(old_receive),
                    Capture::default(),
                    |_| {},
                )
            })
            .unwrap();
        let late_state = state.clone();
        let (ready, waiting) = mpsc::channel();
        let (resume, held) = mpsc::channel();
        let delayed = std::thread::spawn(move || {
            ready.send(()).unwrap();
            held.recv().unwrap();
            (
                late_state.read_connection("old").unwrap_err(),
                late_state.write_connection("old", b"old").unwrap_err(),
                late_state.close_connection(Some("old")).unwrap(),
            )
        });
        waiting
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        assert!(state.close_connection(Some("old")).unwrap());
        assert!(old_send.send(Ok(b'O')).is_err());

        let (send, receive) = mpsc::channel();
        let (events, observed) = mpsc::channel();
        let capture = Capture::default();
        state
            .replace_connection(|| {
                start_connection(
                    "new",
                    ChannelReader(receive),
                    capture.clone(),
                    move |event| {
                        let _ = events.send(event);
                    },
                )
            })
            .unwrap();
        send.send(Ok(b'B')).unwrap();
        assert!(matches!(
            observed
                .recv_timeout(std::time::Duration::from_secs(3))
                .unwrap(),
            ReaderEvent::Data
        ));
        resume.send(()).unwrap();
        assert_eq!(
            delayed.join().unwrap(),
            ("serial-not-open".into(), "serial-not-open".into(), false)
        );
        assert!(capture.0.lock().unwrap().is_empty());
        assert_eq!(state.read_connection("new").unwrap().text, "B");
        state.write_connection("new", b"new").unwrap();
        assert_eq!(*capture.0.lock().unwrap(), b"new");
        assert!(state.close_connection(Some("new")).unwrap());
    }

    #[test]
    fn in_flight_writer_prevents_explicit_close_and_replacement_until_release() {
        struct HeldWriter {
            entered: mpsc::Sender<()>,
            resume: mpsc::Receiver<()>,
            dropped: mpsc::Sender<()>,
            bytes: Arc<Mutex<Vec<u8>>>,
        }
        impl std::io::Write for HeldWriter {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.entered.send(()).unwrap();
                self.resume.recv().unwrap();
                self.bytes.lock().unwrap().extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        impl Drop for HeldWriter {
            fn drop(&mut self) {
                let _ = self.dropped.send(());
            }
        }
        let deadline = std::time::Duration::from_secs(3);
        for shutdown in [false, true] {
            let state = SerialState::default();
            let (send, receive) = mpsc::channel();
            let (entered, started) = mpsc::channel();
            let (resume, held) = mpsc::channel();
            let (dropped, released) = mpsc::channel();
            let (events, observed) = mpsc::channel();
            let bytes = Arc::new(Mutex::new(Vec::new()));
            state
                .replace_connection(|| {
                    start_connection(
                        "old",
                        ChannelReader(receive),
                        HeldWriter {
                            entered,
                            resume: held,
                            dropped,
                            bytes: bytes.clone(),
                        },
                        move |event| {
                            let _ = events.send(event);
                        },
                    )
                })
                .unwrap();

            let writing_state = state.clone();
            let writing = std::thread::spawn(move || writing_state.write_connection("old", b"AT"));
            started.recv_timeout(deadline).unwrap(); // writer really owns native handle
            let check_state = state.clone();
            let (checked, result) = mpsc::channel();
            let check = std::thread::spawn(move || {
                if shutdown {
                    check_state.on_window_destroyed("main");
                    // The real nonblocking window hook must revoke/stop the
                    // reader even while the native write remains in progress.
                    let expires = std::time::Instant::now() + deadline;
                    while check_state.connection.lock().unwrap().is_some()
                        && std::time::Instant::now() < expires
                    {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    assert!(check_state.connection.lock().unwrap().is_none());
                } else {
                    assert_eq!(
                        check_state.close_connection(Some("old")).unwrap_err(),
                        "serial-write-busy"
                    );
                    assert_eq!(
                        check_state
                            .replace_connection(|| panic!(
                                "must not start replacement while writing"
                            ))
                            .unwrap_err(),
                        "serial-write-busy"
                    );
                    assert_eq!(
                        check_state
                            .connection
                            .lock()
                            .unwrap()
                            .as_ref()
                            .unwrap()
                            .session_id,
                        "old"
                    );
                }
                checked.send(()).unwrap();
            });
            result.recv_timeout(deadline).unwrap(); // neither close nor replace waits on write
            check.join().unwrap();
            assert!(
                released.try_recv().is_err(),
                "write has not released its native handle"
            );
            if !shutdown {
                send.send(Ok(b'R')).unwrap();
                assert!(matches!(
                    observed.recv_timeout(deadline).unwrap(),
                    ReaderEvent::Data
                ));
                assert_eq!(state.read_connection("old").unwrap().text, "R");
            } else {
                assert!(send.send(Ok(b'R')).is_err(), "shutdown stopped old reader");
            }
            resume.send(()).unwrap();
            assert!(writing.join().unwrap().is_ok());
            assert_eq!(*bytes.lock().unwrap(), b"AT");
            if !shutdown {
                assert!(state.close_connection(Some("old")).unwrap());
                assert!(!state.close_connection(Some("old")).unwrap());
            }
            released.recv_timeout(deadline).unwrap();
            assert!(state.connection.lock().unwrap().is_none());
        }
    }

    #[test]
    fn serial_open_config_accepts_camel_case_and_missing_optional_settings() {
        let config: SerialOpenConfig = serde_json::from_value(serde_json::json!({
            "portName": "synthetic", "baudRate": 9600
        }))
        .unwrap();
        assert_eq!(config.port_name, "synthetic");
        assert_eq!(config.baud_rate, 9600);
        assert_eq!(config.data_bits, None);
        assert_eq!(config.stop_bits, None);
        assert_eq!(config.parity, None);
        let config: SerialOpenConfig = serde_json::from_value(serde_json::json!({
            "portName": "synthetic", "baudRate": 115200, "dataBits": 7, "stopBits": 2, "parity": "even"
        })).unwrap();
        assert_eq!(config.data_bits, Some(7));
        assert_eq!(config.stop_bits, Some(2));
        assert_eq!(config.parity.as_deref(), Some("even"));
        assert!(serde_json::from_value::<SerialOpenConfig>(
            serde_json::json!({"portName": "synthetic"})
        )
        .is_err());
    }

    #[test]
    fn reader_spawn_failure_is_returned_and_drops_the_job() {
        let source = Arc::new(());
        let capture = source.clone();
        let failure = spawn_reader(
            |_| Err(std::io::Error::other("injected spawn failure")),
            move || drop(capture),
        )
        .unwrap_err();
        assert_eq!(failure, "serial-reader-start-failed");
        assert_eq!(Arc::strong_count(&source), 1);
    }

    #[test]
    fn replacing_and_closing_joins_readers_and_keeps_buffers_separate() {
        let state = SerialState::default();
        let deadline = std::time::Duration::from_secs(3);
        let (send, receive) = mpsc::channel();
        let (events, observed) = mpsc::channel();
        state
            .replace_connection(|| {
                start_connection(
                    "first",
                    ChannelReader(receive),
                    std::io::sink(),
                    move |event| {
                        let _ = events.send(event);
                    },
                )
            })
            .unwrap();
        send.send(Ok(b'A')).unwrap();
        assert!(matches!(
            observed.recv_timeout(deadline).unwrap(),
            ReaderEvent::Data
        ));
        let old_stop = state
            .connection
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .stop
            .clone();
        let (next_send, next_receive) = mpsc::channel();
        let (next_events, next_observed) = mpsc::channel();
        state
            .replace_connection(|| {
                assert!(old_stop.load(Ordering::Acquire));
                assert!(
                    send.send(Ok(b'O')).is_err(),
                    "old reader must already be dropped"
                );
                start_connection(
                    "next",
                    ChannelReader(next_receive),
                    std::io::sink(),
                    move |event| {
                        let _ = next_events.send(event);
                    },
                )
            })
            .unwrap();
        next_send.send(Ok(b'B')).unwrap();
        assert!(matches!(
            next_observed.recv_timeout(deadline).unwrap(),
            ReaderEvent::Data
        ));
        let active_buffer = state
            .connection
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .buffer
            .clone();
        assert_eq!(active_buffer.lock().unwrap().take_all(), b"B");
        next_send
            .send(Err(std::io::Error::other("unplugged")))
            .unwrap();
        match next_observed.recv_timeout(deadline).unwrap() {
            ReaderEvent::Error(message) => assert_eq!(message, "serial-read-failed"),
            ReaderEvent::Data => panic!("expected the read error"),
        }
        assert!(state.close_connection(None).unwrap());
        assert!(!state.close_connection(None).unwrap());
        assert!(next_send.send(Ok(b'X')).is_err());
    }

    #[test]
    fn destroy_rejects_inflight_install_and_subsequent_reopen() {
        let state = SerialState::default();
        assert!(!state.mark_main_destroyed("other-webview"));
        let (send, receive) = mpsc::channel();
        let result = state.replace_connection(|| {
            let connection =
                start_connection("first", ChannelReader(receive), std::io::sink(), |_| {})?;
            assert!(state.mark_main_destroyed("main"));
            assert!(!state.mark_main_destroyed("main"));
            Ok(connection)
        });
        assert_eq!(
            result.as_ref().err().map(String::as_str),
            Some("window-denied")
        );
        assert!(send.send(Ok(b'X')).is_err());
        assert!(!state.close_connection(None).unwrap());
        assert_eq!(
            state
                .replace_connection(|| panic!("closed window must not open a port"))
                .unwrap_err(),
            "window-denied"
        );
    }

    #[test]
    fn destroy_hook_releases_an_established_reader_without_blocking_the_caller() {
        let state = SerialState::default();
        let (_send, receive) = mpsc::channel();
        state
            .replace_connection(|| {
                start_connection("first", ChannelReader(receive), std::io::sink(), |_| {})
            })
            .unwrap();
        state.on_window_destroyed("other-webview");
        assert!(state.connection.lock().unwrap().is_some());
        // Hold the lock across the hook. Synchronous close would deadlock here.
        let active = state.connection.lock().unwrap();
        let stop = active.as_ref().unwrap().stop.clone();
        state.on_window_destroyed("main");
        assert!(!stop.load(Ordering::Acquire));
        drop(active);
        let expires = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !stop.load(Ordering::Acquire) && std::time::Instant::now() < expires {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(stop.load(Ordering::Acquire));
        assert!(!state.close_connection(None).unwrap());
    }

    struct ShortWriter {
        buffer: Vec<u8>,
        max_write: usize,
    }

    impl std::io::Write for ShortWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            let size = bytes.len().min(self.max_write);
            self.buffer.extend_from_slice(&bytes[..size]);
            Ok(size)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn serial_payload_writes_every_byte_before_confirming() {
        let mut writer = ShortWriter {
            buffer: Vec::new(),
            max_write: 1,
        };
        let payload = "测\r\n".as_bytes();
        assert_eq!(
            write_serial_payload(&mut writer, payload).unwrap(),
            "已发送 5 字节"
        );
        assert_eq!(writer.buffer, payload);
    }

    #[test]
    fn serial_payload_reports_write_zero_as_failure() {
        let mut writer = ShortWriter {
            buffer: Vec::new(),
            max_write: 0,
        };
        assert_eq!(
            write_serial_payload(&mut writer, b"AT\r\n").unwrap_err(),
            "serial-write-failed"
        );
    }

    #[test]
    fn baud_rate_zero_is_rejected() {
        assert_eq!(validate_baud_rate(0).unwrap_err(), "serial-baud-invalid");
        assert!(validate_baud_rate(9600).is_ok());
    }

    #[test]
    fn parity_mapping() {
        assert!(parse_parity("none").is_ok());
        assert!(parse_parity("odd").is_ok());
        assert!(parse_parity("even").is_ok());
        assert_eq!(parse_parity("mark").unwrap_err(), "serial-parity-invalid");
    }

    #[test]
    fn hex_formatting() {
        assert_eq!(to_hex(&[0x0A, 0xFF, 0x00]), "0A FF 00");
        assert_eq!(to_hex(&[]), "");
    }

    #[test]
    fn parse_hex_valid_inputs() {
        assert_eq!(parse_hex("0A FF 00").unwrap(), vec![0x0A, 0xFF, 0x00]);
        assert_eq!(parse_hex("0a ff").unwrap(), vec![0x0A, 0xFF]);
        assert_eq!(parse_hex("0x01, 0xA0").unwrap(), vec![0x01, 0xA0]);
        assert_eq!(parse_hex("").unwrap_err(), "serial-hex-empty");
    }

    #[test]
    fn parse_hex_rejects_invalid() {
        // 奇数个字符
        assert_eq!(parse_hex("0A F").unwrap_err(), "serial-hex-odd-length");
        // 非法字符
        assert_eq!(parse_hex("0G FF").unwrap_err(), "serial-hex-invalid");
        assert!(parse_hex("hello").is_err());
    }

    #[test]
    fn buffer_push_take_roundtrip() {
        let mut buf = SerialBuffer::new(16);
        buf.push_bytes(b"hello");
        assert_eq!(buf.take_all(), b"hello");
        assert!(buf.take_all().is_empty());
    }

    #[test]
    fn buffer_evicts_oldest_when_full() {
        let mut buf = SerialBuffer::new(4);
        buf.push_bytes(b"ABCDEF");
        // 容量 4，保留最后 4 字节
        assert_eq!(buf.take_all(), b"CDEF");
        // 溢出丢弃 A、B 共 2 字节
        assert_eq!(buf.take_overflow(), 2);
        // take 后计数清零
        assert_eq!(buf.take_overflow(), 0);
    }

    #[test]
    fn decode_utf8_splits_across_drains() {
        // 3 字节字符「中」= E4 B8 AD，被切分：首轮 2 字节 + 次轮 1 字节
        let (text1, tail1) = decode_utf8_preserving_tail(&[0xE4, 0xB8]);
        assert_eq!(text1, "");
        assert_eq!(tail1, vec![0xE4, 0xB8]);

        let (text2, tail2) = decode_utf8_preserving_tail(&[tail1.as_slice(), &[0xAD]].concat());
        assert_eq!(text2, "中");
        assert!(tail2.is_empty());
    }

    #[test]
    fn decode_utf8_complete_and_ascii() {
        let (text, tail) = decode_utf8_preserving_tail("hello".as_bytes());
        assert_eq!(text, "hello");
        assert!(tail.is_empty());
    }

    #[test]
    fn buffer_concurrent_push_take_conserves_bytes() {
        use std::sync::Barrier;
        const PRODUCERS: usize = 4;
        const PER_PRODUCER: usize = 50_000;
        const TOTAL: usize = PRODUCERS * PER_PRODUCER;

        // 容量足够大，避免溢出，专注验证「不重复、不遗漏」
        let buffer = Arc::new(Mutex::new(SerialBuffer::new(1 << 20)));
        let barrier = Arc::new(Barrier::new(PRODUCERS + 1));
        let mut handles = Vec::new();

        for p in 0..PRODUCERS {
            let buffer = buffer.clone();
            let barrier = barrier.clone();
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                let byte = (p as u8) + 1;
                let chunk = vec![byte; PER_PRODUCER];
                for slice in chunk.chunks(512) {
                    buffer.lock().unwrap().push_bytes(slice);
                }
            }));
        }

        barrier.wait();

        // 消费者：与生产者并发 drain，统计每种字节值出现次数
        let mut counts = [0usize; PRODUCERS + 1];
        let mut drained = 0usize;
        while drained < TOTAL {
            let taken = buffer.lock().unwrap().take_all();
            if taken.is_empty() {
                std::thread::sleep(std::time::Duration::from_millis(1));
                continue;
            }
            for &b in &taken {
                counts[b as usize] += 1;
            }
            drained += taken.len();
        }

        for h in handles {
            h.join().unwrap();
        }

        // 兜底 drain 剩余（理论上应为空）
        let tail = buffer.lock().unwrap().take_all();
        for &b in &tail {
            counts[b as usize] += 1;
        }

        assert_eq!(counts[0], 0, "不应出现非法零字节");
        for (p, &count) in counts.iter().enumerate().skip(1) {
            assert_eq!(count, PER_PRODUCER, "producer {} 字节总量守恒", p);
        }
        // 无溢出（容量充足）
        assert_eq!(buffer.lock().unwrap().take_overflow(), 0);
    }

    /// Bug 修复回归：非法 UTF-8 序列（55 AA 11 重复）必须完整往返，HEX 零丢失
    #[test]
    fn decode_read_chunk_roundtrips_invalid_utf8_hex() {
        let raw = [0x55, 0xAA, 0x11, 0x55, 0xAA, 0x11, 0x55, 0xAA, 0x11];
        let (text, hex, tail) = decode_read_chunk(&[], &raw);
        // 非法字节不得被扣留为 tail（旧实现会丢弃中间字节导致缺码）
        assert!(tail.is_empty(), "非法字节不得扣留为 tail");
        // hex 必须包含全部字节，逐个字节断言
        let parts: Vec<&str> = hex.split_whitespace().collect();
        assert_eq!(
            parts.len(),
            raw.len(),
            "hex 必须包含全部 {} 字节",
            raw.len()
        );
        for (i, part) in parts.iter().enumerate() {
            assert_eq!(*part, format!("{:02X}", raw[i]), "第 {} 字节丢失/错位", i);
        }
        // ASCII 模式：非法字节以 U+FFFD 替换展示，不 panic；合法 ASCII 保留
        assert!(text.contains('\u{FFFD}'), "非法字节应替换为 U+FFFD");
        assert!(text.contains('U'), "合法 ASCII 'U'(0x55) 应保留");
    }

    /// 完整链路：缓冲 push → take_all → decode_read_chunk，hex 与输入完全一致
    #[test]
    fn buffer_to_read_chunk_full_roundtrip() {
        let mut buf = SerialBuffer::new(64);
        let raw = [0x55, 0xAA, 0x11, 0x55, 0xAA, 0x11];
        buf.push_bytes(&raw);
        let drained = buf.take_all();
        assert_eq!(drained, raw);

        let (_, hex, tail) = decode_read_chunk(&[], &drained);
        assert_eq!(hex, "55 AA 11 55 AA 11");
        assert!(tail.is_empty());
    }

    /// 尾字节跨 read 边界拼接：3 字节「中」= E4 B8 AD 被切分后必须完整输出
    #[test]
    fn utf8_tail_joins_across_reads_via_decode_read_chunk() {
        let mut tail: Vec<u8> = Vec::new();
        // 首轮：仅收到前 2 字节（截断前缀，合法保留）
        let (text1, hex1, new_tail1) = decode_read_chunk(&tail, &[0xE4, 0xB8]);
        assert_eq!(text1, "");
        assert_eq!(hex1, "", "未完整字符在 HEX 模式下不应提前显示");
        assert_eq!(new_tail1, vec![0xE4, 0xB8]);
        tail = new_tail1;

        // 次轮：收到剩余 1 字节，拼接后输出完整字符
        let (text2, hex2, new_tail2) = decode_read_chunk(&tail, &[0xAD]);
        assert_eq!(text2, "中");
        assert_eq!(hex2, "E4 B8 AD");
        assert!(new_tail2.is_empty(), "完整字符不应残留 tail");
    }

    /// 纯 ASCII 长文本无回归
    #[test]
    fn decode_read_chunk_ascii_no_regression() {
        let (text, hex, tail) = decode_read_chunk(&[], b"hello world");
        assert_eq!(text, "hello world");
        assert_eq!(hex, "68 65 6C 6C 6F 20 77 6F 72 6C 64");
        assert!(tail.is_empty());
    }

    /// 防御：陈旧 tail 后跟非 continuation 字节时，tail 立即消费（不无限累积）
    #[test]
    fn stale_tail_consumed_when_next_byte_not_continuation() {
        // 首轮留下 0xE4（3 字节引导，缺 2 个 continuation）
        let (_, _, tail1) = decode_read_chunk(&[], &[0xE4]);
        assert_eq!(tail1, vec![0xE4]);
        // 次轮 0x41 不是 continuation：0xE4 无法成字，应整体消费而非继续扣留
        let (text, hex, tail2) = decode_read_chunk(&tail1, &[0x41]);
        assert_eq!(hex, "E4 41", "陈旧 tail 与后续字节都应出现在 hex 中");
        assert!(tail2.is_empty(), "非法组合不得继续扣留 tail");
        assert!(
            text.contains('\u{FFFD}'),
            "无法成字的引导字节以 U+FFFD 展示"
        );
    }
}
