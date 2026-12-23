import React, { useRef, useState } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  Alert,
  Linking,
  Image,
  ActivityIndicator,
  StatusBar,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { requireNativeModule } from "expo";
import { CameraView, useCameraPermissions } from "expo-camera";
import {
  GlassView,
  isLiquidGlassAvailable,
  isGlassEffectAPIAvailable,
} from "expo-glass-effect";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { useKeepAwake } from "expo-keep-awake";

interface Bridge {
  pickDocuments(folder: boolean): Promise<number>;
  unshare(): Promise<number>;
  receiveDocuments(ok: boolean): Promise<number>;
  connect(qr: string, files: boolean): Promise<number>;
  disconnect(): Promise<void>;
  poll(): Promise<string>;
  pick(): Promise<string[]>;
  send(ids: string[]): Promise<number>;
  accept(ok: boolean): Promise<number>;
}
const bridge = requireNativeModule<Bridge>("LumaBridge");
const mint = "#83efd5";
const glass = isGlassEffectAPIAvailable() && isLiquidGlassAvailable();
function Icon({
  name,
  size = 22,
  color = mint,
}: {
  name: SFSymbol;
  size?: number;
  color?: string;
}) {
  return <SymbolView name={name} size={size} tintColor={color} />;
}
function Surface({ children }: { children: React.ReactNode }) {
  return glass ? (
    <GlassView glassEffectStyle="regular" style={s.surface}>
      {children}
    </GlassView>
  ) : (
    <View style={[s.surface, { backgroundColor: "#222d32" }]}>{children}</View>
  );
}
function consent(n: string) {
  return new Promise<boolean>((resolve) =>
    Alert.alert(
      "Save to Photos?",
      "Your paired PC wants to add " + n + " item(s) to your library.",
      [
        { text: "Decline", style: "cancel", onPress: () => resolve(false) },
        { text: "Save", onPress: () => resolve(true) },
      ],
    ),
  );
}
function Screen() {
  const [permission, request] = useCameraPermissions();
  const [mode, setMode] = useState<"idle" | "scan" | "busy" | "online">("idle");
  const [count, setCount] = useState(0);
  const [host, setHost] = useState("");
  const [status, setStatus] = useState("");
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [filesOnly, setFilesOnly] = useState(false);
  const generation = useRef(0);
  const reading = useRef(false);
  const online = mode === "online";
  async function start() {
    if (!permission?.granted && !(await request()).granted) {
      Alert.alert(
        "Camera access needed",
        "Allow camera access to scan the Windows code.",
        [
          { text: "Cancel" },
          { text: "Settings", onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    reading.current = false;
    setStatus("");
    setMode("scan");
  }
  function stop() {
    generation.current++;
    setSharing(false);
    setFilesOnly(false);
    setMode("idle");
    setStatus("");
    setSending(false);
    void bridge.disconnect().catch(() => {});
  }
  async function connect(qr: string) {
    if (reading.current) return;
    reading.current = true;
    const run = ++generation.current;
    setMode("busy");
    try {
      setFilesOnly(files);
      const n = await bridge.connect(qr, files);
      if (run !== generation.current) return;
      setHost(qr.split("/")[2].split(":")[0]);
      setCount(n);
      setMode("online");
      setStatus(
        files
          ? "Ready to transfer files."
          : "Open a photo on Windows or send a selection here.",
      );
      while (run === generation.current) {
        const event = await bridge.poll();
        if (run !== generation.current) return;
        const [op, total] = event.split(":");
        if (op === "count") setCount(Number(total));
        if (op === "files") {
          const names = event.slice(6).split("\n");
          const allow = await new Promise<boolean>((resolve) =>
            Alert.alert(
              "Save " + names.length + " file(s)?",
              names.slice(0, 4).join("\n") +
                (names.length > 4 ? "\n…" : "") +
                "\n\nOn My iPhone → Luma",
              [
                {
                  text: "Decline",
                  style: "cancel",
                  onPress: () => resolve(false),
                },
                { text: "Save", onPress: () => resolve(true) },
              ],
            ),
          );
          if (run !== generation.current) return;
          setStatus(allow ? "Downloading to Files…" : "Declining…");
          const done = await bridge.receiveDocuments(allow);
          if (run !== generation.current) return;
          setStatus(
            allow
              ? "Saved " +
                  done +
                  " of " +
                  names.length +
                  " to On My iPhone → Luma."
              : "Transfer declined.",
          );
        }
        if (op === "offer") {
          const ok = await consent(total);
          if (run !== generation.current) return;
          const saved = await bridge.accept(ok);
          setStatus(
            ok
              ? "Saved " + saved + " of " + total + " to Photos."
              : "Transfer declined.",
          );
        }
      }
    } catch (error) {
      if (run !== generation.current) return;
      stop();
      Alert.alert(
        "Connection ended",
        error instanceof Error
          ? error.message
          : "Check local network access and scan again.",
        [
          { text: "OK" },
          { text: "Settings", onPress: () => void Linking.openSettings() },
        ],
      );
    }
  }
  async function documents(folder = false) {
    if (sending) return;
    const token = generation.current;
    setSending(true);
    try {
      const stopping = folder && sharing;
      setStatus(
        stopping
          ? "Closing folder…"
          : folder
            ? "Choose a folder for read access."
            : "Choose files to send…",
      );
      const n = stopping
        ? await bridge.unshare()
        : await bridge.pickDocuments(folder);
      if (token !== generation.current) return;
      if (n < 0) {
        setStatus("Ready to transfer files.");
        return;
      }
      if (folder) setSharing(!stopping);
      setStatus(
        folder
          ? stopping
            ? "Sharing stopped."
            : "Windows can browse this folder until you stop sharing."
          : "Sent " + n + " file(s) to Downloads → Luma.",
      );
    } catch {
      setStatus("Could not transfer. Check file access and Wi-Fi.");
    } finally {
      if (token === generation.current) setSending(false);
    }
  }
  async function select() {
    setSending(true);
    try {
      const ids = await bridge.pick();
      if (!ids.length) return;
      setStatus("Sending " + ids.length + " originals…");
      const done = await bridge.send(ids);
      setStatus("Sent " + done + " of " + ids.length + " to Pictures / Luma.");
    } catch {
      setStatus(
        "Transfer failed. Check your connection and available storage.",
      );
    } finally {
      setSending(false);
    }
  }
  return (
    <SafeAreaView style={s.app}>
      <StatusBar barStyle="light-content" />
      {mode !== "idle" && <Awake />}
      <View style={s.header}>
        <Image style={s.logo} source={require("./icon.png")} />
        <Text style={s.brand}>Luma</Text>
        <View style={{ flex: 1 }} />
        <View style={s.status}>
          <Icon name={online ? "wifi" : "lock.shield"} size={14} />
          <Text style={s.statusLabel}>
            {online ? "Connected" : "Local Wi-Fi"}
          </Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.content}>
        {(mode === "idle" || (online && !filesOnly)) && (
          <View style={s.tabs}>
            {["Photos", "Files"].map((label, i) => (
              <Pressable
                key={label}
                disabled={sending}
                accessibilityRole="tab"
                accessibilityState={{ selected: files === !!i }}
                onPress={() => setFiles(!!i)}
                style={[s.tab, files === !!i && s.active]}
              >
                <Icon
                  name={i ? "folder" : "photo"}
                  size={17}
                  color={files === !!i ? mint : "#b4bbc6"}
                />
                <Text style={[s.label, { fontSize: 15 }]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <Text style={s.title}>
          {online
            ? files
              ? "Files"
              : "Your library"
            : mode === "scan"
              ? "Scan the code"
              : mode === "busy"
                ? files
                  ? "Connecting…"
                  : "Preparing library…"
                : "Pair with Windows"}
        </Text>
        <Text style={s.body}>
          {online
            ? files
              ? "Receive files in Files → On My iPhone → Luma. Keep Luma open during transfers."
              : "Windows keeps synced thumbnails. Keep Luma open for originals and long transfers."
            : mode === "scan"
              ? "Point your camera at the QR code in Luma."
              : mode === "busy"
                ? files
                  ? "Establishing your private connection."
                  : "Preparing your gallery. Large libraries can take a moment."
                : "Open Luma on your PC and choose Pair iPhone. Use the same Wi-Fi on both devices."}
        </Text>
        {online && files ? (
          <View style={s.fileBox}>
            <Icon name="folder.fill" size={48} />
            <Text style={s.label}>
              {sharing ? "Folder shared" : "Share a folder"}
            </Text>
            <Text style={s.small}>
              Windows can browse and download files inside the folder you
              choose. This access ends when you disconnect.
            </Text>
            <Pressable
              disabled={sending}
              style={s.folderAction}
              onPress={() => void documents(true)}
            >
              <Text style={[s.label, { color: mint }]}>
                {sharing ? "Stop sharing" : "Choose folder"}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={s.stage}>
            {mode === "scan" ? (
              <>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={({ data }) => void connect(data)}
                />
                <View pointerEvents="none" style={s.finder} />
              </>
            ) : (
              <>
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  {[0, 1, 2, 3, 4].map((i) => (
                    <View
                      key={i}
                      style={[
                        s.wave,
                        { bottom: -211 + i * 13, opacity: 1 - i * 0.155 },
                      ]}
                    />
                  ))}
                  {[0, 1, 2].map((i) => (
                    <View
                      key={i}
                      style={[
                        s.wave,
                        s.topWave,
                        { top: -231 + i * 14, opacity: 1 - i * 0.22 },
                      ]}
                    />
                  ))}
                </View>
                {mode === "busy" ? (
                  <ActivityIndicator color={mint} size="large" />
                ) : online ? (
                  <>
                    <Text
                      adjustsFontSizeToFit
                      numberOfLines={1}
                      style={s.number}
                    >
                      {count.toLocaleString()}
                    </Text>
                    <Text style={s.caption}>Photos and videos</Text>
                  </>
                ) : (
                  <Surface>
                    <Icon name="iphone" size={34} color="#f2fffb" />
                    <Icon name="arrow.left.arrow.right" size={21} />
                    <Icon name="desktopcomputer" size={46} color="#f2fffb" />
                  </Surface>
                )}
              </>
            )}
          </View>
        )}
        <View style={s.row}>
          <View style={s.badge}>
            <Icon name={online ? "desktopcomputer" : "lock.fill"} size={19} />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={s.label}>{online ? host : "Private connection"}</Text>
            <Text accessibilityLiveRegion="polite" style={s.small}>
              {online
                ? status
                : files
                  ? "Files only. Photos access is not required."
                  : "Your paired PC can browse Photos and save originals until you disconnect."}
            </Text>
          </View>
        </View>
      </ScrollView>
      {mode !== "busy" && mode !== "scan" && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: sending, disabled: sending }}
          disabled={sending}
          style={({ pressed }) => [
            s.primary,
            { opacity: pressed || sending ? 0.7 : 1 },
          ]}
          onPress={online ? (files ? () => void documents() : select) : start}
        >
          {sending ? (
            <ActivityIndicator color="#0b2423" />
          ) : (
            <Icon
              name={
                online
                  ? files
                    ? "doc"
                    : "photo.on.rectangle"
                  : "qrcode.viewfinder"
              }
              color="#0b2423"
            />
          )}
          <Text style={s.button}>
            {online
              ? sending
                ? "Sending…"
                : files
                  ? "Send files"
                  : "Select & send"
              : "Scan Windows code"}
          </Text>
        </Pressable>
      )}
      {mode !== "idle" && (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [s.cancel, { opacity: pressed ? 0.55 : 1 }]}
          onPress={stop}
        >
          <Text style={s.label}>{online ? "Disconnect" : "Cancel"}</Text>
        </Pressable>
      )}
    </SafeAreaView>
  );
}
function Awake() {
  useKeepAwake();
  return null;
}
export default function App() {
  return (
    <SafeAreaProvider>
      <Screen />
    </SafeAreaProvider>
  );
}
const s = StyleSheet.create({
  tabs: {
    flexDirection: "row",
    backgroundColor: "#1a242f",
    borderRadius: 24,
    padding: 4,
  },
  tab: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 40,
    borderRadius: 20,
  },
  active: { backgroundColor: "#31434b" },
  fileBox: {
    backgroundColor: "#172731",
    padding: 24,
    borderRadius: 28,
    gap: 14,
    marginVertical: 10,
  },
  folderAction: {
    alignSelf: "flex-start",
    backgroundColor: "#244048",
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 24,
  },
  app: { flex: 1, backgroundColor: "#0b1018", paddingHorizontal: 22 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#142a2d",
  },
  statusLabel: { color: mint, fontSize: 13, fontWeight: "600" },
  badge: {
    borderRadius: 15,
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#162930",
  },
  caption: { fontSize: 16, fontWeight: "500", color: "#e4f2f8" },
  finder: {
    width: 200,
    height: 200,
    borderRadius: 28,
    borderWidth: 2,
    borderColor: mint,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 18,
  },
  logo: { width: 32, height: 32, borderRadius: 10 },
  brand: {
    fontWeight: "700",
    fontSize: 22,
    color: "white",
    letterSpacing: -0.6,
  },
  content: { flexGrow: 1, gap: 12, paddingVertical: 18 },
  title: {
    fontSize: 34,
    fontWeight: "700",
    letterSpacing: -1.35,
    color: "white",
  },
  body: { color: "#b2bfc6", fontSize: 17, lineHeight: 24 },
  stage: {
    flexGrow: 1,
    minHeight: 226,
    maxHeight: 350,
    overflow: "hidden",
    borderRadius: 32,
    backgroundColor: "#162c41",
    backgroundImage:
      "linear-gradient(145deg, #3c497e 0%, #16263c 45%, #114344 100%)",
    borderColor: "#ffffff18",
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    marginVertical: 12,
  },
  wave: {
    position: "absolute",
    left: "-12%",
    width: "165%",
    height: 300,
    borderRadius: "50%",
    transform: [{ rotate: "-19deg" }],
    backgroundImage: "linear-gradient(175deg, #56f4ca60, #46c1ce00 43%)",
    borderTopWidth: 1,
    borderColor: "#9cfee665",
  },
  topWave: {
    left: "-51%",
    borderTopWidth: 0,
    borderBottomWidth: 1,
    borderColor: "#b3ceff45",
    backgroundImage: "linear-gradient(5deg, #8eacff55, #a9b7ff00 40%)",
  },
  surface: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    borderRadius: 32,
    paddingHorizontal: 24,
    paddingVertical: 21,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 8,
  },
  label: { color: "white", fontSize: 17, fontWeight: "600" },
  small: { color: "#afbec6", fontSize: 14, lineHeight: 20 },
  primary: {
    minHeight: 58,
    paddingVertical: 12,
    borderRadius: 29,
    backgroundColor: mint,
    justifyContent: "center",
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
    marginBottom: 8,
  },
  button: { fontWeight: "700", fontSize: 17, color: "#0b2423" },
  cancel: { alignItems: "center", padding: 14 },
  number: {
    color: "#f6fffd",
    fontSize: 58,
    fontWeight: "700",
    letterSpacing: -2.2,
    fontVariant: ["tabular-nums"],
  },
});
