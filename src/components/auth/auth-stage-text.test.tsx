import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => search.current }));

import { AuthStageText } from "./auth-stage-text";

afterEach(cleanup);

const text = { en: "Sign in to see your properties.", es: "Inicia sesión para ver tus propiedades." };

it.each([
  ["", text.en, null],
  ["lang=es-MX", text.es, "es-MX"],
  ["lang=fr-FR", text.en, null],
])("follows the page's language parameter (%s)", (query, shown, lang) => {
  search.current = new URLSearchParams(query);
  render(<p data-testid="panel"><AuthStageText text={text} /></p>);
  expect(screen.getByTestId("panel")).toHaveTextContent(shown);
  expect(screen.getByText(shown).getAttribute("lang")).toBe(lang);
});
