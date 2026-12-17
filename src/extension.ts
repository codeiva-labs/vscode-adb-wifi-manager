import * as vscode from "vscode";
import { execFile } from "child_process";
import { promisify } from "util";
import * as fs from "fs";
import * as crypto from "crypto";
import * as QRCode from "qrcode";
import { Bonjour } from "bonjour-service";

const execFileAsync = promisify(execFile);
interface SavedDevice {
  address: string;
  label?: string;
}

class AdbDeviceItem extends vscode.TreeItem {
  constructor(
    public readonly address: string,
    public readonly status: "connected" | "offline" | "disconnected",
    public readonly model?: string,
  ) {
    super(
      model ? `${model} (${address})` : address,
      vscode.TreeItemCollapsibleState.None,
    );
    this.contextValue = status === "connected" ? "connected" : "disconnected";
    this.description = status.toUpperCase();
    this.tooltip = `${address} - Status: ${status}`;
    this.iconPath =
      status === "connected"
        ? new vscode.ThemeIcon(
            "pass-filled",
            new vscode.ThemeColor("testing.iconPassed"),
          )
        : status === "offline"
          ? new vscode.ThemeIcon(
              "warning",
              new vscode.ThemeColor("testing.iconQueued"),
            )
          : new vscode.ThemeIcon("circle-outline");
  }
}

class AdbTreeProvider implements vscode.TreeDataProvider<AdbDeviceItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    AdbDeviceItem | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  constructor(private context: vscode.ExtensionContext) {}
  refresh(): void {
    this._onDidChangeTreeData.fire();
  }
  getTreeItem(element: AdbDeviceItem): vscode.TreeItem {
    return element;
  }
  async getChildren(): Promise<AdbDeviceItem[]> {
    const saved = this.getSavedDevices();
    const activeMap = new Map<string, { state: string; model?: string }>();
    try {
      const output = await runAdb(["devices", "-l"]);
      for (const line of output.split("\n").slice(1)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        const serial = parts[0];
        const state = parts[1];
        if (!serial.includes(":") && !serial.includes("_adb-tls-connect"))
          continue;
        const modelPart = parts.find((p) => p.startsWith("model:"));
        const model = modelPart
          ? modelPart.replace("model:", "").replace(/_/g, " ")
          : undefined;
        activeMap.set(serial, { state, model });
        if (state === "device") await this.saveDevice(serial, model);
      }
    } catch (err: any) {
      vscode.window.showErrorMessage(`ADB Error: ${err.message}`);
    }
    const merged = new Set<string>([
      ...activeMap.keys(),
      ...saved.map((d) => d.address),
    ]);
    const items: AdbDeviceItem[] = [];
    for (const addr of merged) {
      const active = activeMap.get(addr);
      const savedEntry = saved.find((d) => d.address === addr);
      if (active) {
        items.push(
          new AdbDeviceItem(
            addr,
            active.state === "device" ? "connected" : "offline",
            active.model || savedEntry?.label,
          ),
        );
      } else {
        items.push(new AdbDeviceItem(addr, "disconnected", savedEntry?.label));
      }
    }
    return items;
  }
  getSavedDevices(): SavedDevice[] {
    return this.context.globalState.get<SavedDevice[]>("savedDevices", []);
  }
  async saveDevice(address: string, label?: string): Promise<void> {
    const devices = this.getSavedDevices();
    const existing = devices.find((d) => d.address === address);
    if (existing) {
      if (label && !existing.label) existing.label = label;
    } else {
      devices.push({ address, label });
    }
    await this.context.globalState.update("savedDevices", devices);
  }
  async removeDevice(address: string): Promise<void> {
    await this.context.globalState.update(
      "savedDevices",
      this.getSavedDevices().filter((d) => d.address !== address),
    );
    this.refresh();
  }
}

function getAdbBinary(): string {
  const cfg = vscode.workspace
    .getConfiguration("adbWifi")
    .get<string>("adbPath");
  if (cfg && fs.existsSync(cfg)) return cfg;
  const mac = `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`;
  return fs.existsSync(mac) ? mac : "adb";
}

async function runAdb(args: string[]): Promise<string> {
  const { stdout, stderr } = await execFileAsync(getAdbBinary(), args, {
    timeout: 10000,
  });
  return (stdout || stderr).trim();
}

export function activate(context: vscode.ExtensionContext) {
  const provider = new AdbTreeProvider(context);
  vscode.window.registerTreeDataProvider("adbWifiDevices", provider);
  context.subscriptions.push(
    vscode.commands.registerCommand("adbWifi.refresh", () =>
      provider.refresh(),
    ),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("adbWifi.connectNew", async () => {
      const target = await vscode.window.showInputBox({
        prompt: "Enter IP:Port",
        placeHolder: "192.168.1.50:39481",
        ignoreFocusOut: true,
      });
      if (!target) return;
      try {
        const res = await runAdb(["connect", target.trim()]);
        if (res.toLowerCase().includes("connected")) {
          await provider.saveDevice(target.trim());
          vscode.window.showInformationMessage(res);
        } else {
          vscode.window.showWarningMessage(res || "Failed to connect");
        }
      } catch (e: any) {
        vscode.window.showErrorMessage(`Connect failed: ${e.message}`);
      }
      provider.refresh();
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "adbWifi.connectDevice",
      async (item: AdbDeviceItem) => {
        try {
          await runAdb(["disconnect", item.address]).catch(() => {});
          vscode.window.showInformationMessage(
            await runAdb(["connect", item.address]),
          );
        } catch (e: any) {
          vscode.window.showErrorMessage(`Reconnect failed: ${e.message}`);
        }
        provider.refresh();
      },
    ),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "adbWifi.disconnectDevice",
      async (item: AdbDeviceItem) => {
        try {
          vscode.window.showInformationMessage(
            await runAdb(["disconnect", item.address]),
          );
        } catch (e: any) {
          vscode.window.showErrorMessage(`Disconnect error: ${e.message}`);
        }
        provider.refresh();
      },
    ),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "adbWifi.removeSaved",
      async (item: AdbDeviceItem) => {
        await runAdb(["disconnect", item.address]).catch(() => {});
        await provider.removeDevice(item.address);
      },
    ),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("adbWifi.pairCode", async () => {
      const addr = await vscode.window.showInputBox({
        prompt: "Step 1/2: Pairing IP:Port",
        placeHolder: "192.168.1.50:41235",
        ignoreFocusOut: true,
      });
      if (!addr) return;
      const code = await vscode.window.showInputBox({
        prompt: "Step 2/2: 6-digit pairing code",
        placeHolder: "123456",
        ignoreFocusOut: true,
      });
      if (!code) return;
      try {
        vscode.window.showInformationMessage(
          await runAdb(["pair", addr.trim(), code.trim()]),
        );
        provider.refresh();
      } catch (e: any) {
        vscode.window.showErrorMessage(`Pairing failed: ${e.message}`);
      }
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("adbWifi.pairQr", async () => {
      const svc = "studio-" + crypto.randomBytes(4).toString("hex");
      const pwd = crypto.randomBytes(6).toString("hex");
      const payload = `WIFI:T:ADB;S:${svc};P:${pwd};;`;
      const panel = vscode.window.createWebviewPanel(
        "adbQrPair",
        "ADB QR Pairing",
        vscode.ViewColumn.One,
        { enableScripts: false },
      );
      const url = await QRCode.toDataURL(payload, { width: 260, margin: 2 });
      const o = String.fromCharCode(60),
        c = String.fromCharCode(62);
      panel.webview.html = `${o}body style="text-align:center;font-family:sans-serif;padding:32px"${c}${o}h2${c}Scan with Wireless Debugging${o}/h2${c}${o}img src="${url}" /${c}${o}p${c}Waiting for scan...${o}/p${c}${o}/body${c}`;
      const bonjour = new Bonjour();
      const browser = bonjour.find(
        { type: "adb-tls-pairing" },
        async (s: any) => {
          const ip =
            s.addresses?.find((a: string) => a.includes(".")) ||
            s.referer?.address;
          if (ip && s.port) {
            try {
              const res = await runAdb(["pair", `${ip}:${s.port}`, pwd]);
              vscode.window.showInformationMessage(`QR Paired: ${res}`);
              panel.dispose();
              provider.refresh();
            } catch (err: any) {
              vscode.window.showErrorMessage(`QR Pair error: ${err.message}`);
            }
          }
        },
      );
      panel.onDidDispose(() => {
        browser.stop();
        bonjour.destroy();
      });
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("adbWifi.restartServer", async () => {
      try {
        await runAdb(["kill-server"]);
        await runAdb(["start-server"]);
        vscode.window.showInformationMessage("ADB Server restarted cleanly.");
      } catch (e: any) {
        vscode.window.showErrorMessage(`Restart failed: ${e.message}`);
      }
      provider.refresh();
    }),
  );
}
export function deactivate() {}
