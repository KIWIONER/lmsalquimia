'use client';

import React, { useEffect, useRef, memo } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PageData } from "./pdfTextUtils";

interface PdfPageItemProps {
    pageNum: number;
    pdfDoc: PDFDocumentProxy | null;
    scale: number;
    pageData?: PageData;
}

export const PdfPageItem = memo(({
    pageNum,
    pdfDoc,
    scale,
    pageData,
}: PdfPageItemProps) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const renderTaskRef = useRef<RenderTask | null>(null);

    useEffect(() => {
        let isCancelled = false;

        async function renderPage() {
            if (!pdfDoc || !canvasRef.current) return;

            try {
                if (renderTaskRef.current) {
                    try {
                        renderTaskRef.current.cancel();
                    } catch {
                        // ignore cancellation errors
                    }
                }

                const page = await pdfDoc.getPage(pageNum);
                if (isCancelled) return;

                const viewport = page.getViewport({ scale });
                const canvas = canvasRef.current;
                if (!canvas) return;

                const outputScale = window.devicePixelRatio || 1;
                canvas.width = Math.floor(viewport.width * outputScale);
                canvas.height = Math.floor(viewport.height * outputScale);
                canvas.style.width = `${Math.floor(viewport.width)}px`;
                canvas.style.height = `${Math.floor(viewport.height)}px`;

                const ctx = canvas.getContext("2d");
                if (!ctx) return;

                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = "high";

                const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;

                const renderTask = page.render({
                    canvasContext: ctx,
                    canvas,
                    viewport,
                    transform,
                });
                renderTaskRef.current = renderTask;
                await renderTask.promise;
            } catch {
                // RenderingCancelledException or aborted render during rapid zoom/scroll
            }
        }

        void renderPage();

        return () => {
            isCancelled = true;
            if (renderTaskRef.current) {
                try {
                    renderTaskRef.current.cancel();
                } catch {
                    // ignore cancellation errors
                }
            }
        };
    }, [pdfDoc, pageNum, scale]);

    const width = Math.floor((pageData?.originalWidth || 595) * scale);
    const height = Math.floor((pageData?.originalHeight || 842) * scale);

    return (
        <div
            id={`pdf-page-${pageNum}`}
            className="relative bg-white shadow-2xl rounded-sm border border-slate-700/50 shrink-0"
            style={{ width, height }}
        >
            <div className="absolute -top-3.5 right-2 bg-slate-800 text-slate-300 text-[10px] font-mono px-2 py-0.5 rounded shadow border border-slate-700 select-none z-10">
                Pág. {pageNum}
            </div>
            <canvas ref={canvasRef} className="block w-full h-full" />
        </div>
    );
});
PdfPageItem.displayName = "PdfPageItem";
