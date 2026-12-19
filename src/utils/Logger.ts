/**
 * 轻量控制台日志（工具台仅使用 prettyPrimary 欢迎语）
 */
const Logger = {
  prettyPrimary(title: string, ...text: unknown[]): void {
    text.forEach((t) => {
      console.log(
        `%c ${title} %c ${String(t)} %c`,
        'background:#2d8cf0;border:1px solid #2d8cf0;padding:1px;border-radius:4px 0 0 4px;color:#fff;',
        'border:1px solid #2d8cf0;padding:1px;border-radius:0 4px 4px 0;color:#2d8cf0;',
        'background:transparent'
      )
    })
  }
}

export default Logger
