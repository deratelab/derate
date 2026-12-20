# Catalog 1.0 测试夹具

当前协议见 [Catalog 1.0](../../../docs/catalog-package.md)。本目录仅保留独立构造的 `catalog-exchange/{minimal,masking}.zip` 最小交换样例（用于外部独立格式与跨包遮蔽回归）；不随发布产物分发。

内置参考 Seed 位于 [seed-source.json](../../resources/catalog/seed-source.json) 与 [seed.zip](../../resources/catalog/seed.zip)，由 [catalog_exchange_cli.rs](../../tests/catalog_exchange_cli.rs) 与 [public-seed.spec.ts](../../../tests/features/catalog/public-seed.spec.ts) 分别做无头打包校验与前端参考件对账。旧协议、混合成员及异常 SQLite 反例均由测试就地内存构造。
