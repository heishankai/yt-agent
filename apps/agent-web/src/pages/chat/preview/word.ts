import { renderAsync } from 'docx-preview';
import { renderOffice } from './office';

renderOffice(async (data, host) => {
  await renderAsync(data, host, undefined, {
    renderAltChunks: false,
    ignoreWidth: true,
    ignoreHeight: true,
    ignoreFonts: true,
  });
});
