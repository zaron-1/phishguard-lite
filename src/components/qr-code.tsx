import { useMemo } from "react";
import qrcode from "qrcode-generator";

type QrCodeProps = {
  value: string;
  size?: number;
  className?: string;
  label?: string;
};

/**
 * Pure SVG QR code. Works in the browser and on the server (no canvas).
 */
export function QrCode({ value, size = 132, className, label = "Certificate verification QR code" }: QrCodeProps) {
  const { path, viewBox } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const count = qr.getModuleCount();
    const quiet = 4;
    const total = count + quiet * 2;
    let nextPath = "";
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (!qr.isDark(row, col)) continue;
        nextPath += `M${col + quiet} ${row + quiet}h1v1h-1z`;
      }
    }
    return { path: nextPath, viewBox: `0 0 ${total} ${total}` };
  }, [value]);

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={viewBox}
      className={className}
      shapeRendering="crispEdges"
    >
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
