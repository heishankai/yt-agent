import { unzipSync } from 'fflate';

// 只遍历 ZIP 目录，跳过全部解压。超过预览预算的文件仍可下载。
export function checkArchive(data: ArrayBuffer) {
  let count = 0;
  let total = 0;
  unzipSync(new Uint8Array(data), {
    filter({ name, originalSize }) {
      total += originalSize;
      if (
        ++count > 3000 ||
        total > 64 * 1024 * 1024 ||
        (name === 'word/document.xml' && originalSize > 4 * 1024 * 1024)
      ) {
        throw new Error('文档过大');
      }
      return false;
    },
  });
}

export function renderOffice(render: (data: ArrayBuffer, host: HTMLElement) => Promise<void>) {
  document.addEventListener('click', (event) => event.preventDefault(), true);
  window.onmessage = async ({ source, data, ports }) => {
    if (source !== parent || !ports[0]) return;
    window.onmessage = null;
    try {
      checkArchive(data);
      await render(data, document.getElementById('view')!);
      ports[0].postMessage(true);
    } catch {
      ports[0].postMessage(false);
    }
  };
}
