# DeepTutor Lite 0.1.0 试用版

平板独立保存教材、对话、长期记忆和精通之路进度。电脑可以同时学习另一门课，也可以关机。模型回复和新 PDF 的在线解析需要联网。阅读已导入的教材、按关键词查书和查看课程记录都可以离线完成。

## 第一次使用

1. 将本机构建的 `dist\DeepTutor-Lite-0.1.0.apk` 复制到平板，在文件管理器中打开安装。安装包只需传这一个文件。平板上的 ChatGPT 应用无需连接。
2. 点击「设置模型」，填写兼容 OpenAI Chat Completions 的 HTTPS 接口地址、模型名称和 API 密钥。地址填到接口根路径，例如 `https://api.openai.com/v1`。点「保存设置」，再点「测试连接」。测试会向所填服务发送一条简短请求。
3. 希望在切回电脑学习时收到平板提醒，可开启「后台传输与学习通知」并允许系统通知。应用会在生成或处理教材时显示进度通知。系统结束进程会中断请求，重新打开后可查看已保存的内容。
4. 如果电脑已有解析好的书，建议先导入一本教材包。只试用对话和精通之路时，可先留空向量模型和 MinerU Token。

## 把电脑上的资料带到平板

在电脑上双击 [资料交换工具](transfer/launch.cmd)。它使用仓库里的 Python 环境，无需启动电脑版服务。以下路径按本机现有安装举例，使用其他工作区时请选择对应的目录。

| 资料 | Windows 端 | 平板端 |
| --- | --- | --- |
| 教材 | 在「教材」页选择 `D:\DeepTutor\data`，再选已解析的 PDF 或一个知识库，保存为 `.dtkb`。 | 在「教材」页点「导入教材包」。用「查书」搜索一个术语，点页码核对原文。 |
| 长期记忆 | 在「长期记忆」页选择 `D:\DeepTutor\data\memory`，点「导出记忆包」，保存为 `.dtmem`。 | 在「记忆」页点「导入」，核对变更并处理冲突，再确认合并。 |

`.dtkb` 保留原书、公式、插图和 PDF 页序。导入平板时会建立本机索引，无需再次上传给 MinerU。新书可在「设置」填写 MinerU Token 后，从「教材 → 解析 PDF」上传。语义检索需要单独建立索引，这一步会将教材正文发给配置的向量模型。

平板也可以导出这两种文件。电脑接收教材包后，还需把解出的 PDF 添加到电脑版知识库，解析配置匹配时可复用已有结果。电脑合并记忆前会备份受影响的文件。建议在电脑端没有任务写入时接收资料。两端分别保留对话原文和课程进度，文件交换不会同步这两项。

**两个文件都未加密。** 教材包包含原书，记忆包包含偏好和摘要，请通过可信渠道传输。应用不导出服务密钥。平板默认在对话和学习时使用已保存的个人偏好与综合记忆，可在「记忆」页关闭。只有选择「整理对话」并确认后才会把近期对话发送给模型生成记忆建议，保存哪些建议由你决定。

## 用手写笔学习

从「精通之路」新建课程，选一本教材，让导师拟定大纲或自行编写。确认大纲后打开一个知识点，再决定先讲还是做题。概念题用单选，计算题只收选项或结果。答错后可以要求讲解或继续。对已经熟悉的知识点，可点「我已掌握」并确认，后续仍安排复习。

横屏时点右上角「草稿」，可以一边演算一边看题。手掌误触时，可把「笔与手指」切换为「仅笔书写」。草稿按本次打开期间临时保存，点「附到追问」后还需手动发送，正式作答请用题卡。发送图片和原页需要支持图片的模型。若模型只接受文字，请在课程大纲中关闭「备课时附教材原页给模型」。

详细操作见 [教材与解析](KNOWLEDGE.md)、[学习与复习](MASTERY.md) 和 [记忆合并与恢复](MEMORY.md)。[开发记录](../../ANDROID_PLAN.md) 列出了已验证的范围及真机检查项。

## 构建与升级

本次构建使用 JDK 21、Android 平台 36、Build Tools 35.0.0 和 Gradle 8.11.1。项目从 `web/node_modules/katex` 复制数学排版脚本和字体。新检出仓库若缺少依赖，先在 `web` 下执行 `npm ci --legacy-peer-deps`。设置好 `JAVA_HOME` 和 `ANDROID_HOME` 后，在 `apps/android` 下执行以下命令。

```powershell
.\gradlew.bat -PuiTests :app:assembleDebug :app:assembleRelease :app:testDebugUnitTest :app:lintDebug
```

本机已将工具和缓存放到仓库的 `.cache\android-lite`。在仓库根目录打开 PowerShell，可复用已有环境，避免重复下载 Gradle。

```powershell
. .\.cache\android-lite\env.ps1
gradle.bat -p apps/android -PuiTests :app:assembleDebug :app:assembleRelease :app:testDebugUnitTest :app:lintDebug
.\.venv\Scripts\python.exe -B -m unittest apps.android.transfer.test_desktop apps.android.transfer.test_knowledge apps.android.transfer.test_memory
.\.venv\Scripts\python.exe -B apps/android/transfer/knowledge_interop.py
.\.venv\Scripts\python.exe -B apps/android/transfer/memory_interop.py
node --test apps/android/tests/render.test.cjs
```

Windows 上的 `sign-local.ps1` 为发布版签名并校验安装包。只在全新安装且从未创建过密钥时使用 `-InitializeKey`。本机已经生成更新密钥，后续在仓库根目录载入上述环境、提高 `versionCode` 并完成发布构建后，执行 `.\apps\android\sign-local.ps1` 即可。安装包和 SHA-256 校验值写入 `apps\android\dist`。

**请保留本机 `apps\android\.local-signing` 目录和当前 Windows 账户。** 签名密码由当前 Windows 账户加密保存，换机前需单独安排密钥迁移。签名材料、安装包和构建缓存均不进入 Git。更新应使用同一签名覆盖安装，卸载会清除保存在平板上的学习数据。
