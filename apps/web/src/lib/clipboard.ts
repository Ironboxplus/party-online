/**
 * 复制文本与下载文件（顶栏复制房间码 / 邀请链接、监控台导出诊断快照共用）。
 */

/** 优先使用异步剪贴板接口；不可用时退回隐藏文本框 + execCommand。 */
export function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  return new Promise((resolve, reject) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) resolve();
    else reject(new Error('copy'));
  });
}

/** 以浏览器下载方式保存文本文件；环境不支持对象地址时返回 false。 */
export function downloadTextFile(text: string, fileName: string, mime: string): boolean {
  if (typeof URL.createObjectURL !== 'function') return false;
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}
