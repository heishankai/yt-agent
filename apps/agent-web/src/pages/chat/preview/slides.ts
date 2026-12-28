import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer/browser';
import { renderOffice } from './office';

renderOffice(async (data, host) => {
  const viewer = await PptxViewer.open(data, host, {
    zipLimits: RECOMMENDED_ZIP_LIMITS,
    lazySlides: true,
    lazyMedia: true,
    listOptions: { windowed: true, initialSlides: 3, batchSize: 3 },
  });
  window.addEventListener('pagehide', () => viewer.destroy(), { once: true });
});
