import { useEffect, useMemo, useRef, useState } from 'react';
import { Spin } from 'antd';
import type { ViewerProps } from './index';

// 文档样式及内容只存在于独立的空源 iframe，禁止外链、表单、弹窗和同源访问。
function source(ext: string) {
  const nonce = crypto.randomUUID();
  return `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; base-uri 'none'; form-action 'none'">
    <style>body{margin:0}#view{height:100vh;overflow:auto}.docx-wrapper{padding:8px!important}section.docx{padding:24px!important}</style>
    <main id="view"></main><script nonce="${nonce}" src="/preview/${ext === 'docx' ? 'word' : 'slides'}.js"></script>`;
}
export default function Office({ buffer, ext, fail }: ViewerProps) {
  const html = useMemo(() => source(ext), [ext]);
  const [ready, setReady] = useState(false);
  const channel = useRef<MessageChannel>();
  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => fail('文档预览超时，请下载查看'), 15000);
    return () => {
      window.clearTimeout(timer);
      channel.current?.port1.close();
    };
  }, [ready, fail]);

  return (
    <>
      {!ready && <Spin />}
      <iframe
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        title="Office 文档"
        srcDoc={html}
        style={{ visibility: ready ? 'visible' : 'hidden' }}
        onLoad={({ currentTarget }) => {
          if (channel.current) return;
          const { port1, port2 } = (channel.current = new MessageChannel());
          port1.onmessage = ({ data }) => (data === true ? setReady(true) : fail('文档过大或格式异常，请下载查看'));
          currentTarget.contentWindow?.postMessage(buffer, '*', [buffer, port2]);
        }}
      />
    </>
  );
}
