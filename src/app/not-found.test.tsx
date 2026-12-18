import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import RootError from "./error";
import NotFound from "./not-found";

afterEach(cleanup);

it("gives every host a branded 404 with a relative way home", () => {
  render(<NotFound />);
  expect(screen.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
  expect(screen.getByText(/No encontramos esta página/)).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Go to the home page" })).toHaveAttribute("href", "/");
});

it("offers a retry without showing the error's technical message", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const retry = vi.fn();
  render(<RootError error={Object.assign(new Error("relation public.secret does not exist"), { digest: "123" })} unstable_retry={retry} />);
  expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
  expect(screen.queryByText(/relation public|123/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.getByRole("link", { name: "Go to the home page" })).toHaveAttribute("href", "/");
  log.mockRestore();
});
