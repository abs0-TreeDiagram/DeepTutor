# DeepTutor Lite 0.4.1 试用版

平板独立保存教材、对话、长期记忆和精通之路进度。电脑可以同时学习另一门课，也可以关机。模型回复和新 PDF 的在线解析需要联网。阅读已导入的教材、按关键词查书和查看课程记录都可以离线完成。

## 安装与升级

**[下载 DeepTutor Lite 0.4.1 安装包](https://github.com/abs0-TreeDiagram/DeepTutor/raw/refs/heads/android-downloads/DeepTutor-Lite-0.4.1.apk)** · [查看安装包目录](https://github.com/abs0-TreeDiagram/DeepTutor/tree/android-downloads) · [SHA-256 校验文件](https://github.com/abs0-TreeDiagram/DeepTutor/raw/refs/heads/android-downloads/DeepTutor-Lite-0.4.1.apk.sha256)

在 Android 9 或更高版本的平板上下载 APK，用文件管理器打开并按提示安装。安装包单独存放在本仓库的 `android-downloads` 分支，使用平板版无需在电脑上安装 DeepTutor。

**从旧版升级时请使用相同签名的新版 APK 直接覆盖安装。** 自行构建的调试版与这里提供的安装包签名不同，无法直接互相覆盖。若系统提示签名冲突，请保留原应用。卸载会清除平板上的教材、记忆、课程、笔记和对话。

0.4.1 修复了 0.4.0 中长回复频闪、标题和公式停留在原始文本的问题。升级后重新打开原对话即可查看排版，无需重新生成回复。

打开「精通之路」后，在课程列表点「全部笔记」，或在学习时点右上角的「笔记」。长按导师回复并调整选区即可标注。课程列表增加了删除入口，默认保留笔记和摘录。详见[使用指南](MASTERY.md)。

## 第一次使用

1. 点击「设置模型」，填写兼容 OpenAI Chat Completions 的 HTTPS 接口地址、模型名称和 API 密钥。地址填到接口根路径，例如 `https://api.openai.com/v1`。点「保存设置」，再点「测试连接」。测试会向所填服务发送一条简短请求，无需连接平板上的 ChatGPT 应用。
2. 希望在切回电脑学习时收到平板提醒，可开启「后台传输与学习通知」并允许系统通知。应用会在生成或处理教材时显示进度通知。系统结束进程会中断请求，重新打开后可查看已保存的内容。
3. 如果电脑已有解析好的书，建议先导入一本教材包。只试用对话和精通之路时，可先留空向量模型和 MinerU Token。

## 把电脑上的资料带到平板

按[电脑版安装说明](../../README.md#安装电脑版)配置好 Windows 上的 Python 环境后，双击 [资料交换工具](transfer/launch.cmd)，无需启动电脑版服务。以下路径以默认安装为例。若设置了 `DEEPTUTOR_HOME`，请选择该目录下的 `data`。

| 资料 | Windows 端 | 平板端 |
| --- | --- | --- |
| 教材 | 在「教材」页选择仓库下的 `data`，再选已解析的 PDF 或一个知识库，保存为 `.dtkb`。 | 在「教材」页点「导入教材包」。用「查书」搜索一个术语，点页码核对原文。 |
| 长期记忆 | 在「长期记忆」页选择 `data\memory`，点「导出记忆包」，保存为 `.dtmem`。 | 在「记忆」页点「导入」，核对变更并处理冲突，再确认合并。 |

`.dtkb` 保留原书、公式、插图和 PDF 页序。导入平板时会建立本机索引，无需再次上传给 MinerU。新书可在「设置」填写 MinerU Token 后，从「教材 → 解析 PDF」上传。语义检索需要单独建立索引，这一步会将教材正文发给配置的向量模型。

平板也可以导出这两种文件。电脑接收教材包后，还需把解出的 PDF 添加到电脑版知识库，解析配置匹配时可复用已有结果。电脑合并记忆前会备份受影响的文件。建议在电脑端没有任务写入时接收资料。两端分别保留对话原文和课程进度，文件交换不会同步这两项。

**两个文件都未加密。** 教材包包含原书，记忆包包含偏好和摘要，请通过可信渠道传输。应用不导出服务密钥。平板默认在对话和学习时使用已保存的个人偏好与综合记忆，可在「记忆」页关闭。只有选择「整理对话」并确认后才会把近期对话发送给模型生成记忆建议，保存哪些建议由你决定。

## 侧边对话

在已有的普通对话或精通之路课程中，点顶部「侧边对话」。横屏空间充足时可以对照主对话追问，窄屏时点右上角的关闭图标即可返回。查看笔记、教材原页或草稿时，先收起对应面板。

每次发送时，模型会看到当前主对话的近期文字和本段侧边问答。可以直接问「刚才为什么要做这一步」，也可以粘贴原文。图片、未发送的草稿、题卡标准答案和解析均不随请求发送。侧边对话使用当前对话模型，单独消耗模型额度，不查教材库，不读写长期记忆。

每段普通对话、每门课的大纲和每个知识点各有独立的侧边记录。收起侧栏后仍会继续接收回复。已完成的问答保存在本机，点「清空」只会删除当前侧边问答。删除主对话、移除知识点或删除课程时，对应的侧边对话一并删除。

## 学习与手写

从「精通之路」新建课程，可选多本教材，再点「与导师商议大纲」。导师会先了解你的基础和目标。你也可以选择「直接拟定大纲」或「自己编写大纲」。确认大纲后，打开知识点再决定先讲还是做题。学习中仍可商议大纲，修订经预览并确认后生效。

「学习」优先处理待答题和未通过的知识点，「复习」按到期情况列出已通过的内容。答错后可以要求讲解或继续。暂时不想学某一节时可推迟，题目有误时可作废。已掌握的知识点可直接确认通过，后续照常复习。普通对话、讲解和题卡支持在本机排版 Markdown 和数学公式。

横屏时点右上角「草稿」，可以一边演算一边看题。手掌误触时，可把「笔与手指」切换为「仅笔书写」。草稿按本次打开期间临时保存，点「附到追问」后还需手动发送，正式作答请用题卡。发送图片和原页需要支持图片的模型。若模型只接受文字，请在课程大纲中关闭「备课时附教材原页给模型」。

详细操作见 [教材与解析](KNOWLEDGE.md)、[学习与复习](MASTERY.md) 和 [记忆合并与恢复](MEMORY.md)。[开发记录](../../ANDROID_PLAN.md) 列出了已验证的范围及真机检查项。

## 构建、测试与签名

如需自行构建，请下载 [`abs0-dev` 分支](https://github.com/abs0-TreeDiagram/DeepTutor/tree/abs0-dev)的完整源码。建议使用 JDK 21、Android SDK Platform 36、Build Tools 35.0.0 和 Node.js 22。设置好 `JAVA_HOME` 和 `ANDROID_HOME`，确保命令行能运行 `node`。仓库自带的构建脚本会下载 Gradle 8.11.1。

在仓库根目录打开 PowerShell，执行以下命令。若已安装电脑版的网页依赖，可以跳过第一行。

```powershell
npm.cmd --prefix web ci --legacy-peer-deps
.\apps\android\gradlew.bat -p apps/android :app:assembleDebug
```

在 macOS 或 Linux 上，依次执行 `npm --prefix web ci --legacy-peer-deps` 和 `./apps/android/gradlew -p apps/android :app:assembleDebug`。完成后，将 `apps/android/app/build/outputs/apk/debug/app-debug.apk` 复制到平板安装。

Gradle 在编译前调用 [提取脚本](app/mastery-prompts.cjs)，借助 `web/node_modules/js-yaml` 从电脑版的[中文教学规则](../../deeptutor/capabilities/mastery/prompts/zh/mastery_loop.yaml)和[公式规范](../../deeptutor/services/prompt/fragments/zh.yaml)提取大纲、学习、复习和判分所需的提示词。平板另行提供本机支持的操作和每轮任务。源文件变动后重新构建即可更新提示词。安装包还包含 Marked、KaTeX 和公式字体，平板无需安装 Node.js。

如需构建未签名的发布版并运行测试，可在仓库根目录执行以下命令。资料交换测试另需电脑版的 Python 环境。

```powershell
.\apps\android\gradlew.bat -p apps/android -PuiTests :app:assembleDebug :app:assembleRelease :app:testDebugUnitTest :app:lintDebug
.\.venv\Scripts\python.exe -B -m unittest apps.android.transfer.test_desktop apps.android.transfer.test_knowledge apps.android.transfer.test_memory
.\.venv\Scripts\python.exe -B apps/android/transfer/knowledge_interop.py
.\.venv\Scripts\python.exe -B apps/android/transfer/memory_interop.py
node --test apps/android/tests/mastery-prompts.test.cjs apps/android/tests/render.test.cjs apps/android/tests/marks.test.cjs
```

如已安装 Microsoft Edge，可在仓库根目录执行 `node apps/android/tests/reader.browser.cjs`，检查不同屏宽和主题下的排版。界面测试和浏览器检查的预览图保存在 `apps/android/app/build/reports/previews`。

Windows 上的 [sign-local.ps1](sign-local.ps1) 为发布版签名并校验安装包。仅在首次创建自己的签名密钥时执行 `.\apps\android\sign-local.ps1 -InitializeKey`。后续更新请提高 `versionCode`，完成发布构建后执行 `.\apps\android\sign-local.ps1`。安装包和 SHA-256 校验文件写入 `apps\android\dist`。

**请保留本机 `apps\android\.local-signing` 目录和当前 Windows 账户。** 签名密码由当前 Windows 账户加密保存，换机前需单独安排密钥迁移。签名密钥、密码和构建缓存均不进入 Git。
