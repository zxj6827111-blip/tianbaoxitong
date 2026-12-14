const express = require('express');
const multer = require('multer');
const { AppError } = require('../errors');
const { requireAuth, requireRole } = require('../middleware/auth');
const flow = require('../services/finalWorkflow');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 4, fieldSize: 128 }
});
const run = handler => (req, res, next) => handler(req, res).catch(next);
const base = '/drafts/:id';
const sendPdf = (res, row, disposition) => {
  res.set('X-PDF-SHA256', row.pdf_sha);
  res.set('Content-Disposition', disposition + '; filename="final-' + row.id + '.pdf"');
  return res.type('application/pdf').send(row.pdf);
};

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.get('/status', (req, res) => res.json({ enabled: process.env.FINAL_ENABLED === 'true' }));
router.use((req, res, next) => {
  if (process.env.FINAL_ENABLED === 'true') return next();
  return next(new AppError({ statusCode: 501, code: 'NOT_IMPLEMENTED', message: 'FINAL stage is reserved for Phase 2' }));
});
router.get('/health', (req, res) => res.json({ status: 'ok', stage: 'FINAL' }));
router.use(requireAuth, requireRole(['admin', 'maintainer', 'reporter']), (req, res, next) => {
  if (req.user.can_create_final && !req.user.roles.includes('viewer')) return next();
  return next(new AppError({ statusCode: 403, code: 'FINAL_FORBIDDEN', message: '账号未开通决算填报。' }));
});

router.get('/grants', requireRole(['admin']), run(async (req, res) => res.json(await flow.grantCandidates())));
router.put('/grants', requireRole(['admin']), run(async (req, res) => res.json(await flow.grant(req.user, req.body))));
router.get('/drafts', run(async (req, res) => res.json(await flow.list(req.user))));
router.post('/drafts', upload.single('file'), run(async (req, res) => {
  const result = await flow.upload(req.user, req.body, req.file);
  res.status(result.existing ? 200 : 201).json(result);
}));
router.get(base, run(async (req, res) => res.json(await flow.detail(req.user, req.params.id))));
router.patch(base, run(async (req, res) => res.json(await flow.save(req.user, req.params.id, req.body))));
router.post(base + '/preview', run(async (req, res) => res.json(await flow.preview(req.user, req.params.id, req.body))));
router.get(base + '/preview/:previewId', run(async (req, res) =>
  sendPdf(res, await flow.view(req.user, req.params.id, req.params.previewId, req.method === 'GET'), 'inline')));
router.post(base + '/confirm', run(async (req, res) =>
  res.status(201).json(await flow.confirm(req.user, req.params.id, req.body))));
router.get(base + '/versions/:versionId', run(async (req, res) =>
  sendPdf(res, await flow.download(req.user, req.params.id, req.params.versionId), 'attachment')));

module.exports = router;
