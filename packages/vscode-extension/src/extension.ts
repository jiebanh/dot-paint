import type * as vscode from "vscode";
import { DotPaintEditorProvider } from "./dotPaintEditorProvider";
import { registerExportApngCommand } from "./exportApngCommand";
import { registerExportGifCommand } from "./exportGifCommand";
import { registerExportPngCommand } from "./exportPngCommand";

export function activate(context: vscode.ExtensionContext): void {
  const { provider, disposable } = DotPaintEditorProvider.create(context);
  context.subscriptions.push(disposable);
  context.subscriptions.push(registerExportPngCommand(provider));
  context.subscriptions.push(registerExportApngCommand(provider));
  context.subscriptions.push(registerExportGifCommand(provider));
}

export function deactivate(): void {}
