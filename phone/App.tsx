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
  connect(qr: string): Promise<number>;
  disconnect(): Promise<void>;
  poll(): Promise<string>;
  pick(): Promise<string[]>;
  send(ids: string[]): Promise<number>;
  accept(ok: boolean): Promise<number>;
}
const bridge = requireNativeModule<Bridge>("LumaBridge");
const mint = "#76efd0";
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
      const n = await bridge.connect(qr);
      if (run !== generation.current) return;
      setHost(qr.split("/")[2].split(":")[0]);
      setCount(n);
      setMode("online");
      setStatus("Open a photo on Windows or send a selection here.");
      while (run === generation.current) {
        const event = await bridge.poll();
        if (run !== generation.current) return;
        const [op, total] = event.split(":");
        if (op === "count") setCount(Number(total));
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
        <Icon name={online ? "wifi" : "lock.shield"} size={17} />
        <Text style={s.small}>{online ? "Connected" : "Local Wi-Fi"}</Text>
      </View>
      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.title}>
          {online
            ? "Your library"
            : mode === "scan"
              ? "Scan the code"
              : mode === "busy"
                ? "Reading Photos…"
                : "Pair with Windows"}
        </Text>
        <Text style={s.body}>
          {online
            ? "Keep Luma open while you browse on your PC."
            : mode === "scan"
              ? "Point your camera at the QR code in Luma."
              : mode === "busy"
                ? "Preparing your gallery. Large libraries can take a moment."
                : "Connect both devices to the same Wi-Fi and open Luma on your PC."}
        </Text>
        <View style={s.stage}>
          {mode === "scan" ? (
            <CameraView
              style={StyleSheet.absoluteFill}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={({ data }) => void connect(data)}
            />
          ) : (
            <>
              {[290, 218, 146].map((d) => (
                <View
                  key={d}
                  style={[s.ring, { height: d, width: d, borderRadius: d / 2 }]}
                />
              ))}
              {mode === "busy" ? (
                <ActivityIndicator color={mint} size="large" />
              ) : online ? (
                <>
                  <Text style={s.number}>{count.toLocaleString()}</Text>
                  <Text style={s.small}>Photos and videos</Text>
                </>
              ) : (
                <Surface>
                  <Icon name="desktopcomputer" size={54} />
                </Surface>
              )}
            </>
          )}
        </View>
        <View style={s.row}>
          <Icon name={online ? "desktopcomputer" : "lock.fill"} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={s.label}>{online ? host : "Private connection"}</Text>
            <Text style={s.small}>
              {online
                ? status
                : "Pairing lets this PC browse your accessible library and request originals until you disconnect."}
            </Text>
          </View>
        </View>
      </ScrollView>
      {mode !== "busy" && mode !== "scan" && (
        <Pressable
          disabled={sending}
          style={({ pressed }) => [
            s.primary,
            { opacity: pressed || sending ? 0.7 : 1 },
          ]}
          onPress={online ? select : start}
        >
          <Icon
            name={online ? "photo.on.rectangle" : "qrcode.viewfinder"}
            color="#0b2423"
          />
          <Text style={s.button}>
            {online
              ? sending
                ? "Sending…"
                : "Select & send"
              : "Scan Windows code"}
          </Text>
        </Pressable>
      )}
      {mode !== "idle" && (
        <Pressable style={s.cancel} onPress={stop}>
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
  app: { flex: 1, backgroundColor: "#0c1318", paddingHorizontal: 24 },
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
  content: { flexGrow: 1, gap: 14, paddingVertical: 20 },
  title: {
    fontSize: 34,
    fontWeight: "700",
    letterSpacing: -1.2,
    color: "white",
  },
  body: { color: "#b2bfc6", fontSize: 17, lineHeight: 24 },
  stage: {
    flexGrow: 1,
    minHeight: 250,
    maxHeight: 360,
    overflow: "hidden",
    borderRadius: 32,
    backgroundColor: "#10252c",
    justifyContent: "center",
    alignItems: "center",
    marginVertical: 12,
  },
  ring: {
    position: "absolute",
    borderWidth: 1,
    borderColor: "#73eccc29",
    backgroundColor: "#45dabc08",
  },
  surface: { borderRadius: 30, padding: 20, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 8,
  },
  label: { color: "white", fontSize: 17, fontWeight: "600" },
  small: { color: "#afbec6", fontSize: 14, lineHeight: 20 },
  primary: {
    height: 58,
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
  number: { color: mint, fontSize: 46, fontWeight: "700", letterSpacing: -2 },
});
