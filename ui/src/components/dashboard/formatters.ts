export const formatCurrency = (value: number | null | undefined) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '--';
  }

  const abs = Math.abs(Number(value));
  if (abs >= 100000000) {
    return `${(Number(value) / 100000000).toFixed(2)} 亿元`;
  }
  if (abs >= 10000) {
    return `${(Number(value) / 10000).toFixed(2)} 万元`;
  }
  return `${Number(value).toLocaleString('zh-CN')} 元`;
};

export const formatCount = (value: number | null | undefined) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '--';
  }
  return Number(value).toLocaleString('zh-CN');
};

export const formatPercent = (value: number | null | undefined) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '--';
  }
  return `${(Number(value) * 100).toFixed(1)}%`;
};

export const formatDateTime = (value: string | null | undefined) => {
  if (!value) {
    return '--';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
};

export const pickMetricColor = (index: number) => {
  const palette = ['#2563eb', '#0f766e', '#7c3aed', '#ea580c', '#dc2626'];
  return palette[index % palette.length];
};
