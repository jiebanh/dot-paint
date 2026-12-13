import { buildGifBytes, deserialize, upscaleIndices } from "@dot-paint/core";
import * as vscode from "vscode";
import type { DotPaintEditorProvider } from "./dotPaintEditorProvider";

const SCALE_CHOICES = ["1x", "2x", "4x", "8x"];

/**
 * Simpler than exportApngCommand.ts: GIF needs no platform deflate step at
 * all (core.buildGifBytes hand-rolls its own LZW compression), and no
 * render()/RGBA step either - frames are already palette-index pixels, and
 * GIF is itself an indexed-color format.
 */
export function registerExportGifCommand(provider: DotPaintEditorProvider): vscode.Disposable {
  return vscode.commands.registerCommand("dotPaint.exportGif", async () => {
    const doc = provider.getActiveDocument();
    if (!doc) {
      vscode.window.showErrorMessage("Dot Paint: open a .dpaint file to export it as a GIF.");
      return;
    }

    const scaleChoice = await vscode.window.showQuickPick(SCALE_CHOICES, {
      placeHolder: "Export scale",
    });
    if (!scaleChoice) return; // cancelled
    const scaleFactor = Number(scaleChoice.replace("x", ""));

    const state = deserialize(doc.getContent());
    const frames = state.frames.map((frame) => ({
      pixels: upscaleIndices(frame, state.width, state.height, scaleFactor),
      delayMs: state.frameIntervalMs,
    }));
    const buffer = Buffer.from(
      buildGifBytes(state.width * scaleFactor, state.height * scaleFactor, state.theme.colors, frames),
    );

    const defaultUri = doc.uri.with({ path: doc.uri.path.replace(/\.dpaint(-anim)?$/, ".gif") });
    const destination = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { "GIF image": ["gif"] },
    });
    if (!destination) return;

    await vscode.workspace.fs.writeFile(destination, buffer);
    vscode.window.showInformationMessage(`Dot Paint: exported ${vscode.workspace.asRelativePath(destination)}`);
  });
}
