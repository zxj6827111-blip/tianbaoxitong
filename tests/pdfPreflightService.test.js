jest.mock('pdf-parse', () => ({
  PDFParse: jest.fn()
}));

const fs = require('node:fs/promises');
const { PDFParse } = require('pdf-parse');
const { validatePdfOutput } = require('../src/services/pdfPreflightService');

describe('pdfPreflightService', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('dummy'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const unit = () => {
    const titles = [
      '财务收支预算总表', '收入预算总表', '支出预算总表', '财政拨款收支预算总表',
      '一般公共预算支出功能分类预算表', '政府性基金预算支出功能分类预算表',
      '国有资本经营预算支出功能分类预算表', '一般公共预算基本支出部门预算经济分类预算表',
      '“三公”经费和机关运行经费预算表'
    ].map((label, i) => '2025年' + (i === 8 ? '单位' : '预算单位') + label);
    const body = '这里是合成样例编制主体已经补录确认的机构职能或预算情况说明段落。';
    return ['2025年区级单位预算 预算单位：试验机构', '目录 ' + titles.join(' ') + ' 六、其他相关情况说明',
      ...['主要职能', '机构设置', '名词解释', '2025年单位预算编制说明'].map(s => s + body),
      ...titles.map((title, i) => [
        title, '编制单位：试验机构', '单位：' + (i === 8 ? '万元' : '元'),
        i === 0 ? '本年收入 收入总计 支出总计' : i === 3 ? '财政拨款收入 收入总计 支出总计' : '合计 合计',
        i === 8 ? '0.00 0.00 0.00 0.00 0.00 0.00 12.34' : '1,234,567'
      ].join(' ')), '其他相关情况说明' + body];
  };
  const setup = texts => {
    const parser = {
      getInfo: jest.fn().mockResolvedValue({ pages: texts.map(() => ({ width: 841.68, height: 595.44 })) }),
      getText: jest.fn().mockResolvedValue({ pages: texts.map((text, i) => ({ num: i + 1, text })) }),
      destroy: jest.fn().mockResolvedValue(undefined)
    };
    PDFParse.mockImplementation(() => parser);
    return parser;
  };
  const inspect = () => validatePdfOutput({ pdfPath: 'mock.pdf', year: 2025, caliber: 'unit', unitName: '试验机构' });

  it('requires physical A4 sections and all nine table bodies in order', async () => {
    const parser = setup(unit());
    const report = await inspect();
    expect(report.pageCount).toBe(16);
    expect(report.tablePages).toEqual([[7], [8], [9], [10], [11], [12], [13], [14], [15]]);
    expect(report.findings).toEqual([]);
    expect(parser.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['TOC is not a report', t => t.splice(2), 'MISSING_TABLE_BODY'],
    ['one interior blank page', t => t.splice(7, 0, ''), 'BLANK_PAGES'],
    ['multiple blank pages', t => t.splice(6, 0, '', ''), 'BLANK_PAGES'],
    ['wrong issuer', t => { t[8] = t[8].replace('试验机构', '其他机构'); }, 'TABLE_HEADER_MISMATCH'],
    ['wrong unit', t => { t[14] = t[14].replace('单位：万元', '单位：元'); }, 'TABLE_HEADER_MISMATCH'],
    ['reference errors', t => { t[7] += ' #REF!'; }, 'PLACEHOLDER_OR_FORMULA_ERROR'],
    ['unprinted section', t => { t[4] = '名词解释'; }, 'SPARSE_PAGES']
  ])('rejects %s', async (_label, change, code) => {
    const texts = unit();
    change(texts);
    const parser = setup(texts);
    await expect(inspect()).rejects.toMatchObject({
      code: 'PDF_PREFLIGHT_FAILED', statusCode: 422,
      details: { findings: expect.arrayContaining([expect.objectContaining({ code })]) }
    });
    expect(parser.destroy).toHaveBeenCalledTimes(1);
  });

  it('does not mistake the suffix of another amount for a missing value', () => {
    const texts = unit();
    const workbook = { SheetNames: Array.from({ length: 16 }, (_, i) => String(i)), Sheets: {
      6: { A2: { v: '2025年预算单位财务收支预算总表' }, B10: { t: 'n', v: 234567 } }
    } };
    const { inspectBudget } = require('../src/services/pdfPreflightService').__private;
    const result = inspectBudget({ workbook, pages: texts.map(text => ({ text })), pageInfo: [],
      year: 2025, caliber: 'unit', unitName: '试验机构' });
    expect(result.findings).toContainEqual(expect.objectContaining({ code: 'TABLE_VALUE_MISSING', table: 1 }));
  });

  it('does not flag sparse text on table-like pages', async () => {
    const parser = {
      getInfo: jest.fn().mockResolvedValue({
        pages: [
          { width: 841.68, height: 595.44 },
          { width: 841.68, height: 595.44 }
        ]
      }),
      getText: jest.fn().mockResolvedValue({
        text: 'table only',
        pages: [
          { num: 1, text: '\u90e8\u95e8\u9884\u7b9702\u8868' },
          { num: 2, text: '\u5408\u8ba1' }
        ]
      }),
      destroy: jest.fn().mockResolvedValue(undefined)
    };
    PDFParse.mockImplementation(() => parser);

    let error;
    try {
      await validatePdfOutput({ pdfPath: 'mock.pdf' });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeDefined();
    expect(error.code).toBe('PDF_PREFLIGHT_FAILED');
    const codes = (error.details?.findings || []).map((item) => item.code);
    expect(codes).not.toContain('SPARSE_PAGES');
    expect(parser.destroy).toHaveBeenCalledTimes(1);
  });

  it('still flags sparse text on narrative pages', async () => {
    const parser = {
      getInfo: jest.fn().mockResolvedValue({
        pages: [
          { width: 841.68, height: 595.44 },
          { width: 841.68, height: 595.44 }
        ]
      }),
      getText: jest.fn().mockResolvedValue({
        text: 'narrative',
        pages: [
          { num: 1, text: '\u540d\u8bcd\u89e3\u91ca' },
          { num: 2, text: '\u8fd9\u662f\u6b63\u6587\u5185\u5bb9\u3002\u8fd9\u4e00\u9875\u6709\u5b8c\u6574\u53e5\u5b50\u4e14\u6587\u5b57\u8db3\u591f\u957f\u3002' }
        ]
      }),
      destroy: jest.fn().mockResolvedValue(undefined)
    };
    PDFParse.mockImplementation(() => parser);

    let error;
    try {
      await validatePdfOutput({ pdfPath: 'mock.pdf' });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeDefined();
    expect(error.code).toBe('PDF_PREFLIGHT_FAILED');
    const sparseFinding = (error.details?.findings || []).find((item) => item.code === 'SPARSE_PAGES');
    expect(sparseFinding).toBeDefined();
    expect(sparseFinding.pages.map((item) => item.page)).toContain(1);
    expect(parser.destroy).toHaveBeenCalledTimes(1);
  });
});
