import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import RecordPaymentPage from "./page";

const { getOptions, getActive, getUser, form } = vi.hoisted(() => ({
  getOptions: vi.fn(), getActive: vi.fn(), getUser: vi.fn(), form: vi.fn(),
}));
vi.mock("@/lib/data/finance", () => ({ getManualPaymentOptions: getOptions }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: getActive }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));
vi.mock("./manual-payment-form", () => ({ ManualPaymentForm: (props: unknown) => { form(props); return null; } }));

const organizationId = "90000000-0000-4000-8000-000000000001";
const actorId = "90000000-0000-4000-8000-000000000002";

beforeEach(() => {
  getActive.mockReset().mockResolvedValue(organizationId);
  getOptions.mockReset().mockResolvedValue({ mode: "ready", options: [] });
  getUser.mockReset().mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  form.mockReset();
});
afterEach(cleanup);

it("binds the recording form to the server-selected workspace and verified user", async () => {
  render(await RecordPaymentPage());
  expect(getOptions).toHaveBeenCalledExactlyOnceWith(organizationId);
  expect(getUser).toHaveBeenCalledTimes(1);
  expect(form).toHaveBeenCalledExactlyOnceWith({ actorId, organizationId, options: [], disabled: false });
});

it("requires a verified actor and leaves disconnected preview disabled", async () => {
  getUser.mockRejectedValueOnce(new Error("Session unavailable"));
  const live = render(await RecordPaymentPage());
  expect(screen.getByText("Payment review unavailable")).toBeVisible();
  expect(form).toHaveBeenLastCalledWith({ actorId: null, organizationId, options: [], disabled: true });
  live.unmount();
  getActive.mockResolvedValueOnce(null);
  getOptions.mockResolvedValueOnce({ mode: "setup", options: [] });
  render(await RecordPaymentPage());
  expect(screen.getByText("Preview only")).toBeVisible();
  expect(form).toHaveBeenLastCalledWith({ actorId: null, organizationId: null, options: [], disabled: true });
  expect(getUser).toHaveBeenCalledTimes(1);
});
