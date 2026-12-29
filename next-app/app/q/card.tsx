import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

// The picture WhatsApp, LinkedIn and the like show when someone shares a
// quote page's link (app/q/[org]/opengraph-image.tsx and the route's):
// the company, the route or routes, the "from" price and the usual time,
// on the same navy card as safitms.com's own. English: the page's title
// and description carry the visitor's language.

export const CARD_SIZE = { width: 1200, height: 630 };

const INK = "#F5F2EA";
const SOFT = "rgba(245, 242, 234, 0.74)";
const RULE = "rgba(245, 242, 234, 0.28)";
const ACCENT = "#4CD39A";
const AMBER = "#E0A83E";

export type CardStop = { name: string; border: boolean };

export async function quoteCard(card: {
  company: string;
  title: string;
  // "From USD 6,350 per truck", or null for "price on request".
  price: string | null;
  // "Usually 12–14 days", when known.
  time: string | null;
  // The route's stops, for one route; or up to four "A → B · USD n" lines.
  stops?: CardStop[];
  lines?: string[];
  // In place of the price line (a tracking link: "On the road · expected around 2 Jan").
  status?: string;
  // The line at the bottom left.
  foot?: string;
}) {
  const [bold, medium] = await Promise.all([
    readFile(join(process.cwd(), "assets/fonts/Manrope-700.ttf")),
    readFile(join(process.cwd(), "assets/fonts/Manrope-500.ttf")),
  ]);
  const stops = card.stops ?? [];
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "60px 72px 52px",
          color: INK,
          fontFamily: "Manrope",
          background: "radial-gradient(circle at 82% 12%, #2B4F7A 0%, #16304F 42%, #0F213A 100%)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <span style={{ fontSize: 26, fontWeight: 700, color: SOFT }}>{card.company}</span>
          <div style={{ display: "flex", fontSize: card.title.length > 34 ? 58 : 68, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2, maxWidth: 1060 }}>
            {card.title}
          </div>
          <div style={{ display: "flex", gap: 28, fontSize: 32, fontWeight: 700 }}>
            <span style={{ color: card.price || card.status ? ACCENT : SOFT }}>{card.status ?? card.price ?? "Price on request"}</span>
            {card.time ? <span style={{ color: INK }}>{card.time}</span> : null}
          </div>
        </div>

        {stops.length >= 2 ? (
          <div style={{ display: "flex", position: "relative", height: 70 }}>
            <div style={{ position: "absolute", left: 10, right: 10, top: 11, height: 3, background: RULE }} />
            {stops.map((s, i) => {
              const left = `${(i / (stops.length - 1)) * 100}%`;
              const align = i === 0 ? "flex-start" : i === stops.length - 1 ? "flex-end" : "center";
              const shift = i === 0 ? "0" : i === stops.length - 1 ? "-100%" : "-50%";
              return (
                <div key={`${s.name}${i}`} style={{ position: "absolute", left, top: 0, display: "flex", flexDirection: "column", alignItems: align, gap: 8, transform: `translateX(${shift})` }}>
                  <div
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: s.border ? 4 : 12,
                      ...(s.border ? { transform: "rotate(45deg) scale(0.85)" } : {}),
                      border: `3px solid ${s.border ? AMBER : INK}`,
                      background: s.border ? AMBER : INK,
                    }}
                  />
                  <span style={{ fontSize: 22, fontWeight: 700 }}>{s.name}</span>
                </div>
              );
            })}
          </div>
        ) : card.lines?.length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {card.lines.slice(0, 4).map((l) => (
              <span key={l} style={{ fontSize: 26, fontWeight: 500, color: INK }}>{l}</span>
            ))}
          </div>
        ) : (
          <div style={{ display: "flex" }} />
        )}

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 20, fontWeight: 500, color: SOFT }}>
          <span>{card.foot ?? "Ask for a firm quote · EN / FR"}</span>
          <span style={{ color: INK, fontWeight: 700 }}>safitms.com</span>
        </div>
      </div>
    ),
    {
      ...CARD_SIZE,
      fonts: [
        { name: "Manrope", data: bold, style: "normal", weight: 700 },
        { name: "Manrope", data: medium, style: "normal", weight: 500 },
      ],
    },
  );
}
