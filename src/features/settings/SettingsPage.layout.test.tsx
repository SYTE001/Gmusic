import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { SettingsPage } from "./SettingsPage";

vi.mock("./CloudAccountSection", () => ({
  CloudAccountSection: () => null,
}));

vi.mock("./CloudMigrationSection", () => ({
  CloudMigrationSection: () => null,
}));

vi.mock("./LibraryMetadataSection", () => ({
  LibraryMetadataSection: () => null,
}));

describe("SettingsPage information architecture", () => {
  it("offers a flat, user-facing category list", () => {
    render(<SettingsPage />);
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const labels = within(nav)
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(labels).toEqual([
      "Appearance",
      "Playback",
      "Lyrics",
      "Library & Import",
      "Cloud & Data",
      "Advanced",
      "About",
    ]);
  });

  it("keeps both import actions permanently available under Library & Import", () => {
    render(<SettingsPage />);
    const section = document.getElementById("settings-library");
    expect(section).not.toBeNull();
    expect(within(section as HTMLElement).getByRole("button", { name: /import music/i })).toBeTruthy();
    expect(within(section as HTMLElement).getByRole("button", { name: /folder/i })).toBeTruthy();
  });
});
