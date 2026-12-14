const crypto = require('node:crypto');
const fsConstants = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { ensureReportDir, getReportFilePath } = require('./reportStorage');
const { AppError } = require('../errors');

const execFileAsync = promisify(execFile);

const resolveSofficeTempDir = async () => {
  const candidates = [];

  if (process.env.SOFFICE_TEMP_DIR) {
    candidates.push(path.resolve(process.env.SOFFICE_TEMP_DIR));
  }

  if (process.platform === 'win32') {
    const systemDrive = process.env.SystemDrive || 'C:';
    candidates.push(path.join(systemDrive, 'temp', 'govbudget_soffice_tmp'));
  }

  candidates.push(path.join(os.tmpdir(), 'govbudget_soffice_tmp'));

  for (const candidate of candidates) {
    try {
      await fs.mkdir(candidate, { recursive: true });
      await fs.access(candidate, fsConstants.constants.W_OK);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }

  throw new AppError({
    statusCode: 500,
    code: 'PDF_CONVERSION_FAILED',
    message: 'Unable to prepare writable temp directory for PDF conversion.'
  });
};

const renderPdfFromExcel = async ({ excelPath, reportVersionId, suffix = 'report.pdf' }) => {
  await ensureReportDir();
  const pdfPath = getReportFilePath({ reportVersionId, suffix });
  const soffice = process.env.SOFFICE_PATH || 'soffice';
  const parent = await resolveSofficeTempDir();
  const work = await fs.mkdtemp(path.join(parent, 'convert-'));
  const staging = pdfPath + '.' + crypto.randomUUID() + '.partial';
  try {
    const result = path.join(work, path.parse(excelPath).name + '.pdf');
    const profile = pathToFileURL(path.join(work, 'profile')).href;
    // Concurrent jobs must not join a running desktop instance, or reuse
    // another job's stale output. The input is our own values-only export.
    await execFileAsync(soffice, [
      '-env:UserInstallation=' + profile, '--headless', '--norestore',
      '--convert-to', 'pdf:calc_pdf_Export', '--outdir', work, path.resolve(excelPath)
    ], {
      timeout: 120000, killSignal: 'SIGKILL',
      env: { ...process.env, TEMP: work, TMP: work, TMPDIR: work }
    });
    const bytes = await fs.readFile(result);
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
        || !bytes.subarray(-2048).includes('%%EOF')) throw new Error('invalid PDF');
    const pdfSha = crypto.createHash('sha256').update(bytes).digest('hex');
    await fs.writeFile(staging, bytes, { flag: 'wx', mode: 0o600 });
    await fs.rename(staging, pdfPath);
    return { pdfPath, pdfSha };
  } catch (error) {
    throw new AppError({
      statusCode: 500,
      code: 'PDF_CONVERSION_FAILED',
      message: error?.killed ? 'PDF 转换超时，请稍后重试。' : 'PDF 转换失败，未生成有效文件，请检查 LibreOffice 环境。',
      details: { reason: error?.code || 'INVALID_OUTPUT' }
    });
  } finally {
    await fs.rm(staging, { force: true });
    await fs.rm(work, { recursive: true, force: true });
  }
};

module.exports = { renderPdfFromExcel };
