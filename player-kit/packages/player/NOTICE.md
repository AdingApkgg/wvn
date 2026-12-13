# 来源与边界

播放器驱动取自本项目的公开客户端文件。`runtime/source-lock.json` 记录生成时所用的上游文件 SHA-256。SDK 的适配和宿主示例不包含游戏、作品清单、账号、存档、授权令牌或对象存储配置。

WVN Player Kit 自有代码、文档和示例采用 [MIT 许可证](./LICENSE)。分发时请保留版权声明和许可文本。

SHA-256 实现来自 [@noble/hashes 2.4.0](runtime/hash/UPSTREAM.md)，保留 Paul Miller 的[原始 MIT 许可证](runtime/hash/LICENSE)。源码包中的 `tools/LICENSE` 也是该依赖的许可文件。

[ONScripterYuri](https://github.com/YuriSizuku/OnscripterYuri) 引擎沿用上游 GPL-2.0 许可。各引擎的二进制、游戏数据和素材由接入方另行提供，按各自的许可使用。Player Kit 的 MIT 许可不涵盖这些内容。
