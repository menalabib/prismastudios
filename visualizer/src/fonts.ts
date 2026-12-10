import lemonRegular from "../../assets/fonts/LEMONMILK-Regular.otf?url";
import lemonBold from "../../assets/fonts/LEMONMILK-Bold.otf?url";
import kufiRegular from "@fontsource/noto-kufi-arabic/files/noto-kufi-arabic-arabic-400-normal.woff2?url";
import kufiBold from "@fontsource/noto-kufi-arabic/files/noto-kufi-arabic-arabic-700-normal.woff2?url";
import { ARABIC_FONT, DISPLAY_FONT } from "./brand";

let ready: Promise<void> | null = null;

/** Loads the display and Arabic fonts once; every render waits on this first. */
export function ensureFonts(): Promise<void> {
  ready ??= (async () => {
    const faces = [
      new FontFace(DISPLAY_FONT, `url(${lemonRegular})`, { weight: "400" }),
      new FontFace(DISPLAY_FONT, `url(${lemonBold})`, { weight: "700" }),
      new FontFace(ARABIC_FONT, `url(${kufiRegular})`, { weight: "400" }),
      new FontFace(ARABIC_FONT, `url(${kufiBold})`, { weight: "700" }),
    ];
    await Promise.all(faces.map(async (face) => document.fonts.add(await face.load())));
  })();
  return ready;
}
