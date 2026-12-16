"use client";

import { createContext, Fragment, useContext, type CSSProperties, type ReactNode } from "react";
import { docPalette, footerLine, letterheadLines, type CompanyDetails } from "@/lib/company";

// The signed-in company's letterhead and branding for every page below
// app/(app)/layout.tsx -- print sheets are portalled into <body>, and
// context still reaches them. Admin -> Company refreshes the layout after
// a save, so the next printout carries the new details.
const Company = createContext<CompanyDetails>({
  name: "",
  registration_no: null,
  tax_id: null,
  address: null,
  contact_phone: null,
  contact_email: null,
  bank_details: null,
  logo: null,
  brand_color: null,
  document_footer: null,
});

// A CSS string, safe inside a <style> element whatever the company typed.
const cssString = (s: string) =>
  `"${s.replace(/[\r\n]+/g, " ").replace(/[\\"<>]/g, (ch) => "\\" + ch.charCodeAt(0).toString(16).padStart(6, "0"))}"`;

// The CSS variables a printout's colours come from (see #sheet in
// globals.css). Also set on Admin's preview, for a colour not saved yet.
export function docColorVars(brand: string | null | undefined): CSSProperties {
  const p = docPalette(brand);
  return {
    "--doc-accent": p.accent,
    "--doc-ink": p.ink,
    "--doc-on": p.on,
    "--doc-soft": p.soft,
    "--doc-rule": p.rule,
  } as CSSProperties;
}

// Every printed page's footer, in the bottom margin: the company's line on
// the left, "2 / 3" on the right. Chrome and Edge print margin boxes;
// elsewhere the footer is simply left off. A printout with its own footer
// (the truck reports) sets one after this, which wins.
function printCss(c: CompanyDetails) {
  const vars = Object.entries(docColorVars(c.brand_color)).map(([k, v]) => `${k}: ${v};`).join(" ");
  const font = "font: 7.5pt Helvetica, Arial, sans-serif; color: #5b6472";
  return `:root { ${vars} }
@page {
  @bottom-left { content: ${cssString(footerLine(c))}; ${font} }
  @bottom-right { content: counter(page) " / " counter(pages); ${font} }
}`;
}

export function CompanyProvider({ company, children }: { company: CompanyDetails; children: ReactNode }) {
  return (
    <Company.Provider value={company}>
      <style>{printCss(company)}</style>
      {children}
    </Company.Provider>
  );
}

export const useCompany = () => useContext(Company);

// The left half of a printed document's header: the company's logo, its
// name and its details underneath. The same on every printout.
export function Letterhead({ company }: { company?: CompanyDetails }) {
  const fromContext = useCompany();
  const c = company ?? fromContext;
  const lines = letterheadLines(c);
  return (
    <div className="co">
      {/* A data URL, already scaled down: nothing for next/image to optimise,
          and it's there the instant the print dialog opens. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {c.logo ? <img className="co-logo" src={c.logo} alt="" /> : null}
      <h1>{c.name}</h1>
      {lines.length ? (
        <p>
          {lines.map((line, i) => (
            <Fragment key={i}>
              {i ? <br /> : null}
              {line}
            </Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}
