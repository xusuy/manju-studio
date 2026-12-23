# 后端约定

仅在 server 内开发。src 按 security、domain、validators、agents、routes 分层，文件名用 lowerCamelCase，接口以 @manju/shared 为准。templates 存放去剧名化的中文规则模板。tests 下按功能命名 *.test.ts，临时剧目和运行数据放 server/.data/ 下独立测试目录，验收后按用户授权清理。真实剧目只读。dist 由 TypeScript 生成。

## 当前任务
2026-12-23 双路验收返工后待 Windows 正常进程权限环境复验 npm run test -w @manju/server，重点确认真实 Node 子进程树取消和释锁。

## 完成记录
2026-12-23 修复 #14、#2、#8、#6、#5、#11、#12。类型检查和构建通过，临时静态页独立检查 4 条通过。默认 Vitest 进程池因 spawn EPERM 未启动，线程池加载构建产物验证 45 条通过、1 条失败，真实 Node 测试仍在执行器探测时受限。

2026-12-23 已实现 Express 4 接口、文件与来源保护、剧目扫描和创建、七步状态、三类校验、Agent 调度与 SSE。沿用冻结的 @manju/shared 契约和既有依赖。build、typecheck 和测试源码类型检查通过。默认 Vitest 工作进程启动报 spawn EPERM。用 Vitest 线程池加载编译产物跑同一批用例，41 条通过、1 条失败。真实剧目只读 5 条全过，真实 Node 取消测试在 where.exe 探测时受限。
