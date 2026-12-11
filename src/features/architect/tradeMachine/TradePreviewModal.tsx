import React, { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useImageDownload } from '@/shared/hooks/useImageDownload';
import TradeExportCapture from './TradeExportCapture';
import type { TradePreviewModalProps } from './tradePreviewExportTypes';

const TradePreviewModal = ({
  open,
  onClose,
  teams = [],
  previewAuthority,
  snapshotValidationDetails,
  yearKey,
  simulationNotice,
  swapProgram,
  asOfDate,
  withWarnings,
}: TradePreviewModalProps) => {
  const exportRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.6);

  useLayoutEffect(() => {
    if (!open) return;

    const updateScale = () => {
      if (!exportRef.current) return;
      const height = exportRef.current.offsetHeight;
      const availableHeight = window.innerHeight - 80;
      const heightScale = availableHeight / height;
      const availableWidth = window.innerWidth - 40;
      const widthScale = Math.min(availableWidth, 1200) / 1200;
      setScale(Math.min(heightScale, widthScale, 1));
    };

    updateScale();
    window.addEventListener('resize', updateScale);
    const observer = new ResizeObserver(updateScale);
    if (exportRef.current) observer.observe(exportRef.current);

    return () => {
      window.removeEventListener('resize', updateScale);
      observer.disconnect();
    };
  }, [open]);

  const downloadImage = useImageDownload(exportRef);
  const handleDownload = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    downloadImage('trade.png', { backgroundColor: '#111', pixelRatio: 2 });
  };

  if (!open) return null;

  return (
    <>
      <div style={{ position: 'absolute', top: -9999, left: -9999 }}>
        <TradeExportCapture
          ref={exportRef}
          teams={teams}
          previewAuthority={previewAuthority}
          snapshotValidationDetails={snapshotValidationDetails}
          yearKey={yearKey}
          simulationNotice={simulationNotice}
          swapProgram={swapProgram}
          asOfDate={asOfDate}
          withWarnings={withWarnings}
        />
      </div>
      <div
        className="fixed inset-0 z-50 bg-cockpit-void/80 flex items-center justify-center p-8 overflow-auto"
        onClick={onClose}
      >
        <div
          className="relative mx-auto"
          style={{
            transform: `scale(${scale})`,
            transformOrigin: 'center',
            width: '1200px',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Close sits outside the overflow-hidden capture card so it never
              overlaps the summary header (date) baked into the export. */}
          <button
            onClick={onClose}
            className="absolute -top-5 -right-5 z-30 rounded-full border border-cockpit-edge bg-cockpit-slab p-2 text-cockpit-text-secondary shadow-lg hover:text-cockpit-text-primary hover:bg-cockpit-raised transition-colors"
            title="Close"
          >
            <X size={22} />
          </button>
          <div className="rounded-2xl border border-cockpit-edge shadow-2xl overflow-hidden bg-cockpit-slab relative">
            <TradeExportCapture
              teams={teams}
              previewAuthority={previewAuthority}
              snapshotValidationDetails={snapshotValidationDetails}
              yearKey={yearKey}
              simulationNotice={simulationNotice}
              swapProgram={swapProgram}
              asOfDate={asOfDate}
              withWarnings={withWarnings}
            />
            <div className="absolute bottom-4 left-1/2 transform -translate-x-1/2 z-30">
              <button
                onClick={handleDownload}
                className="bg-cockpit-info text-cockpit-void text-lg font-semibold px-4 py-1.5 rounded-md shadow-lg hover:bg-cockpit-info/90 transition"
              >
                Download
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default TradePreviewModal;
