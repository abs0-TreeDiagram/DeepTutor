# 教材导入与回传

电脑端和 Android 端共用 `.dtkb` 教材包。每本书保留原 PDF、MinerU 解析正文、公式、图片和对应的 PDF 页序。导入平板后可直接按关键词检索、跳转原页和向导师提问。两台设备各自在本地建立索引。

## 把已有教材带到平板

在 Windows 上双击 [资料交换工具](transfer/launch.cmd)，选择包含 `knowledge_bases` 和 `parse_cache` 的数据目录。在教材页点击「选择 PDF」或「选择知识库」，将教材包存到新文件。导出时程序只读取所选原文和解析缓存，无需启动服务。

也可以在仓库根目录打开 PowerShell，使用 DeepTutor 的 Python 环境导出。请将示例路径替换为实际位置，输出文件名需尚未使用。

```powershell
.\.venv\Scripts\python.exe apps\android\transfer\knowledge.py "D:\课程\知识库\微积分\raw\教材.pdf" --cache "D:\课程\parse_cache" -o "D:\课程\微积分.dtkb"
```

可以同时选多份 PDF，也可以传入包含 `raw` 的知识库目录。对标准的 `knowledge_bases\<库名>\raw` 目录，工具自动查找同一工作区的 `parse_cache`。整库导出只选 PDF，相同原文只保存一次。

工具按原文件的 SHA-256 摘要和已完成的解析配置查找缓存。若同一教材保留了多种解析结果，且页码清单无法确定版本，可用 `--signature` 指定缓存中的 16 位配置编号。选中的 PDF 缺少解析结果、页码错位或图片缺失时，导出会停止。可以先在电脑版重新解析受影响的教材，或只选其余资料导出。

将教材包复制到平板，在「教材」中选择「导入教材包」。同一个 PDF 再次导入时会保留书架上已有的版本。如需更换解析结果，请先保存现有教材包，再移除旧版并导入新版。

## 在平板直接建立知识库

在「设置」中填写 MinerU Token，选择 `pipeline` 或 `vlm` 并保存。进入「教材」，点击「解析 PDF」并确认上传。解析时默认自动检测语言，启用公式和表格识别。每段最多 180 页，文件过大时还会减少单段页数。整个 PDF 保存在本机供阅读，网络请求仅上传待解析的 PDF 或其分段。

若网络中断或系统终止进程，请选择同一个文件并使用相同模型。应用会尝试继续查询尚未完成的任务，并复用已下载的分段。Android 清理缓存或 MinerU 任务过期后，部分内容可能需要重新上传。完成后，单击教材名可打开原文，「查书」的搜索结果可直接打开对应页。页码按 PDF 首页为第 1 页计算，可能与纸质书页脚不同。

默认检索在平板上按中文、英文和公式中的词汇查找相关页。可在配置向量模型后，打开每本教材的菜单并选择「建立语义索引」。该功能将逐页提取的正文发给配置的服务。后续语义检索也会发送搜索词。清除语义索引后仍可使用本机关键词检索。

## 从平板回传电脑

在平板的教材菜单中选择「导出教材包」。将文件传到电脑后，在资料交换工具中指定工作区数据目录，点击「接收教材包」并选择保存位置。也可以通过以下命令接收。请只接收来自可信设备的文件，妥善保管包含原书和解析结果的教材包。输出目录由程序新建。

```powershell
.\.venv\Scripts\python.exe apps\android\transfer\knowledge.py --receive "D:\课程\微积分.dtkb" -o "D:\课程\平板教材" --cache "D:\课程\parse_cache"
```

命令只向指定的缓存目录补充缺失的结果，会打印提取出的 PDF 路径。请在电脑版知识库中正常添加这些 PDF。若只需提取教材和解析文件，省略 `--cache`。导入时应选择相同的解析模型与参数，以便电脑版复用缓存。平板直接解析对应电脑端的 MinerU 云端模式、自动语言、开启公式与表格、未强制 OCR、关闭小扫描件归一化及每段 180 页。配置不一致时，电脑版可能再次调用解析服务。检索索引仍由电脑端建立。

## 格式与限制

版本 1 使用 ZIP 封装。根目录下的 `manifest.json` 记录版本、书名、PDF 页数和每个文件的 SHA-256。书目目录名为原 PDF 的完整摘要。每页对应 `pages.jsonl` 中的一行，`page` 从 1 起，`text` 存放正文，`images` 存放相对路径。`blocks.jsonl` 保留从 0 起的原始页索引、内容块和标题。原 PDF、Markdown、图片和解析配置分别使用 `source.pdf`、`full.md`、`images/`、`mineru.json`。包中不含模型密钥、对话或课程进度。

每包最多 100 本，解压总量上限约 2 GiB，每本原 PDF 最大 512 MiB、最多 10,000 页。每份正文文件最大 96 MiB，单张插图最大 32 MiB，单页文字和图片路径合计不超过 2 MiB。加密 PDF 需先解密。校验值用于发现损坏，不能验证发送者身份。

## 离线验证

电脑端的单元测试只使用临时生成的 PDF 和缓存。完成 Android 的调试构建与单元测试后，可以再执行跨端测试，验证电脑与 Kotlin 端互相读写教材包。跨端测试需要沿用构建时的 JDK 和 Gradle 缓存目录，使用已知的样例页数替代真机 PDF 渲染器，不访问云端。

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s apps\android\transfer -p test_knowledge.py
.\.venv\Scripts\python.exe apps\android\transfer\knowledge_interop.py
```

在 `apps/android` 中给 Gradle 传入 `-PuiTests :app:testDebugUnitTest --tests org.deeptutor.lite.KnowledgeTabletTest` 可单独检查长教材。该测试用 PDFBox 在本地生成 181 页尺寸各异的 PDF，验证第 180 页和第 181 页分属两段、模拟断线后继续解析，再读取回传教材的末页并核对图形位置。网络响应由内存中的样例提供，绘制使用 PDFBox 的 Android 版本。系统 PDF 阅读器与真实 MinerU 服务仍需在设备上验证。
