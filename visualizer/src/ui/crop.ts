import type { Rect } from "../types";

/** A square crop of an image, in the image's own pixels. */
export type Crop = Rect;

export function centredSquare(w: number, h: number): Crop {
  const s = Math.min(w, h);
  return { x: Math.round((w - s) / 2), y: Math.round((h - s) / 2), w: s, h: s };
}

/** The image cut to the crop, at most max pixels across. */
export async function applyCrop(image: ImageBitmap, crop: Crop, max = 2400): Promise<ImageBitmap> {
  const size = Math.min(max, crop.w);
  return createImageBitmap(image, crop.x, crop.y, crop.w, crop.h, { resizeWidth: size, resizeHeight: size, resizeQuality: "high" });
}

/**
 * Opens the crop window: a square frame over the image, which the user drags and zooms.
 * Resolves with the chosen crop, or null if they cancel.
 */
export function chooseCrop(image: ImageBitmap, initial?: Crop): Promise<Crop | null> {
  const dialog = document.querySelector<HTMLDialogElement>("#crop")!;
  const canvas = document.querySelector<HTMLCanvasElement>("#crop-canvas")!;
  const zoom = document.querySelector<HTMLInputElement>("#crop-zoom")!;
  const ctx = canvas.getContext("2d")!;
  const iw = image.width, ih = image.height;
  const minSide = Math.min(iw, ih);
  // The crop is kept as a centre and a side, in image pixels.
  const start = initial ?? centredSquare(iw, ih);
  let side = start.w;
  let cx = start.x + start.w / 2, cy = start.y + start.h / 2;
  const minCrop = Math.max(64, minSide / 8);

  const clampCrop = () => {
    side = Math.max(minCrop, Math.min(minSide, side));
    cx = Math.max(side / 2, Math.min(iw - side / 2, cx));
    cy = Math.max(side / 2, Math.min(ih - side / 2, cy));
  };

  const draw = () => {
    const dpr = devicePixelRatio || 1;
    const view = canvas.clientWidth;
    if (canvas.width !== Math.round(view * dpr)) { canvas.width = Math.round(view * dpr); canvas.height = Math.round(view * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // The frame shows the crop exactly; around it, the rest of the photo is dimmed.
    const pad = view * 0.08, frame = view - pad * 2;
    const k = frame / side;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, view, view);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, pad - (cx - side / 2) * k, pad - (cy - side / 2) * k, iw * k, ih * k);
    ctx.fillStyle = "rgba(0,0,0,0.62)";
    ctx.fillRect(0, 0, view, pad);
    ctx.fillRect(0, view - pad, view, pad);
    ctx.fillRect(0, pad, pad, frame);
    ctx.fillRect(view - pad, pad, pad, frame);
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(pad, pad, frame, frame);
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const f of [1 / 3, 2 / 3]) {
      ctx.moveTo(pad + frame * f, pad); ctx.lineTo(pad + frame * f, pad + frame);
      ctx.moveTo(pad, pad + frame * f); ctx.lineTo(pad + frame, pad + frame * f);
    }
    ctx.stroke();
  };

  // The slider runs from the whole short side (0) to the tightest crop (1).
  const toSlider = () => { zoom.value = String(1 - (side - minCrop) / Math.max(1, minSide - minCrop)); };
  const fromSlider = () => { side = minSide - Number(zoom.value) * (minSide - minCrop); clampCrop(); draw(); };

  let drag: { x: number; y: number; cx: number; cy: number } | null = null;
  const imagePerPixel = () => side / (canvas.clientWidth * 0.84);
  const down = (e: PointerEvent) => { canvas.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, cx, cy }; };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const k = imagePerPixel();
    cx = drag.cx - (e.clientX - drag.x) * k;
    cy = drag.cy - (e.clientY - drag.y) * k;
    clampCrop();
    draw();
  };
  const up = () => { drag = null; };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    side *= Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
    clampCrop();
    toSlider();
    draw();
  };
  const resize = () => draw();

  clampCrop();
  toSlider();
  dialog.showModal();
  requestAnimationFrame(draw);
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", wheel, { passive: false });
  zoom.addEventListener("input", fromSlider);
  addEventListener("resize", resize);

  return new Promise((resolve) => {
    const finish = (result: Crop | null) => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      zoom.removeEventListener("input", fromSlider);
      removeEventListener("resize", resize);
      dialog.removeEventListener("cancel", onCancel);
      use.removeEventListener("click", onUse);
      cancel.removeEventListener("click", onCancelClick);
      dialog.close();
      resolve(result);
    };
    const use = document.querySelector<HTMLButtonElement>("#crop-use")!;
    const cancel = document.querySelector<HTMLButtonElement>("#crop-cancel")!;
    const onUse = () => finish({ x: Math.round(cx - side / 2), y: Math.round(cy - side / 2), w: Math.round(side), h: Math.round(side) });
    const onCancelClick = () => finish(null);
    const onCancel = (e: Event) => { e.preventDefault(); finish(null); };
    use.addEventListener("click", onUse);
    cancel.addEventListener("click", onCancelClick);
    dialog.addEventListener("cancel", onCancel);
  });
}
