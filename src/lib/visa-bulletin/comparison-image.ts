import type { PublicComparison } from "./comparison";

// Draw only these public values, never screenshot the surrounding form or the
// personalized forecast. No external images, fonts, uploads or third parties.
export function drawComparison(canvas: HTMLCanvasElement, card: PublicComparison) {
  canvas.width = 1080;
  canvas.height = 1152;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not supported");
  const ink = "#081629", paper = "#f3f8ff", blue = "#65d6ff", pale = "#b8cee5";
  const box = (x: number, y: number, w: number, h: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
  };
  const text = (value: string, x: number, y: number, size: number, color: string, weight = 500, width = 944) => {
    ctx.font = weight + " " + size + "px Arial, sans-serif";
    ctx.fillStyle = color;
    ctx.fillText(value, x, y, width);
  };
  box(0, 0, 1080, 1152, ink);
  box(0, 0, 1080, 12, blue);
  text("ImmigrationClock", 64, 86, 36, blue, 700);
  text("U.S. VISA BULLETIN", 687, 86, 30, pale, 600, 325);
  text(card.category, 64, 187, 70, paper, 700);
  text(card.country, 66, 252, 46, pale);
  card.lines.forEach((line, i) => {
    const top = 312 + i * 295;
    box(64, top, 952, 265, "#132c48");
    box(64, top, 7, 265, blue);
    text(line.title, 100, top + 63, 42, paper, 700, 538);
    text(line.change, 656, top + 62, 34, blue, 700, 332);
    box(100, top + 94, 877, 2, "#365370");
    text(card.before.label, 100, top + 148, 31, pale, 500, 395);
    text(card.after.label, 588, top + 148, 31, pale, 500, 395);
    text(line.before, 100, top + 215, 45, paper, 600, 395);
    text("→", 506, top + 215, 43, blue);
    text(line.after, 588, top + 215, 45, paper, 700, 395);
  });
  text("Source: U.S. Department of State • Visa Bulletin", 64, 953, 32, pale);
  text("Public cutoffs only. Not a filing or approval decision.", 64, 1004, 31, pale);
  text("Free monthly alerts at immigrationclock.com", 64, 1090, 39, blue, 700);
}

export function downloadComparison(card: PublicComparison) {
  const canvas = document.createElement("canvas");
  drawComparison(canvas, card);
  const link = document.createElement("a");
  link.download = "ImmigrationClock-Visa-Bulletin.png";
  link.href = canvas.toDataURL("image/png");
  document.body.appendChild(link);
  link.click();
  link.remove();
}
