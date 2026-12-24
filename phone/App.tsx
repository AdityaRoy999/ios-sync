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
  Animated,
  AccessibilityInfo,
  Easing,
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

type Item = { id: string; name: string; kind: "photo" | "video" | "file" };
interface Bridge {
  tools(pending: string): Promise<string>;
  stage(media: boolean): Promise<Item[]>;
  discard(id: string): Promise<void>;
  sendItem(id: string): Promise<boolean>;
  pickDocuments(folder: boolean): Promise<number>;
  unshare(): Promise<number>;
  receiveDocuments(ok: boolean): Promise<number>;
  connect(qr: string, files: boolean, quick: boolean): Promise<number>;
  syncAll(): Promise<string[]>;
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
    <GlassView glassEffectStyle="clear" colorScheme="dark" style={s.surface}>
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
function Flow({ incoming, reduce }: { incoming: boolean; reduce: boolean }) {
  const travel = useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (reduce) return;
    const loop = Animated.loop(
      Animated.timing(travel, {
        toValue: 1,
        duration: 1250,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [reduce, travel]);
  return (
    <View style={s.flow}>
      <Animated.View
        style={{
          transform: [
            {
              translateX: travel.interpolate({
                inputRange: [0, 1],
                outputRange: incoming ? [52, -52] : [-52, 52],
              }),
            },
          ],
          opacity: reduce
            ? 1
            : travel.interpolate({
                inputRange: [0, 0.28, 0.72, 1],
                outputRange: [0, 1, 1, 0],
              }),
        }}
      >
        <Icon name={incoming ? "arrow.left" : "arrow.right"} size={24} />
      </Animated.View>
    </View>
  );
}
function Modes({
  index,
  change,
  locked,
  limited,
  reduce,
}: {
  index: number;
  change: (i: number) => void;
  locked: boolean;
  limited: boolean;
  reduce: boolean;
}) {
  const [width, setWidth] = useState(0);
  const x = useRef(new Animated.Value(index)).current;
  React.useEffect(() => {
    if (reduce) {
      x.setValue(index);
      return;
    }
    const a = Animated.spring(x, {
      toValue: index,
      stiffness: 340,
      damping: 34,
      mass: 1,
      useNativeDriver: true,
    });
    a.start();
    return () => a.stop();
  }, [index, reduce, x]);
  const size = Math.max(0, (width - 8) / 3);
  return (
    <View style={s.tabs} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {size > 0 && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 4,
            top: 4,
            bottom: 4,
            width: size,
            transform: [{ translateX: Animated.multiply(x, size) }],
          }}
        >
          {glass ? (
            <GlassView
              glassEffectStyle="regular"
              colorScheme="dark"
              style={s.lens}
            />
          ) : (
            <View style={[s.lens, { backgroundColor: "#31434b" }]} />
          )}
        </Animated.View>
      )}
      {["Photos", "Files", "Send/Receive"].map((label, i) => (
        <Pressable
          key={label}
          accessibilityRole="tab"
          accessibilityState={{
            selected: i === index,
            disabled: locked || (limited && i === 0),
          }}
          disabled={locked || (limited && i === 0)}
          onPress={() => change(i)}
          style={[s.tab, limited && i === 0 && { opacity: 0.4 }]}
        >
          <Icon
            name={i === 2 ? "arrow.left.arrow.right" : i ? "folder" : "photo"}
            size={18}
            color={index === i ? mint : "#aab4bf"}
          />
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={{
              fontSize: 13,
              fontWeight: "600",
              color: index === i ? "white" : "#b8c2cc",
            }}
          >
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
function Screen() {
  const [permission, request] = useCameraPermissions();
  const [mode, setMode] = useState<"idle" | "scan" | "busy" | "online">("idle");
  const [count, setCount] = useState(0);
  const [host, setHost] = useState("");
  const [status, setStatus] = useState("");
  const [sending, setSending] = useState(false);
  const [section, setSection] = useState(0);
  const quick = section === 2,
    files = section !== 0;
  const [items, setItems] = useState<Item[]>([]);
  const [receiving, setReceiving] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [reduce, setReduce] = useState(true);
  React.useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduce,
    );
    return () => sub.remove();
  }, []);
  const [sharing, setSharing] = useState(false);
  const [filesOnly, setFilesOnly] = useState(false);
  const generation = useRef(0);
  const reading = useRef(false);
  const online = mode === "online";
  const pendingTool = useRef("");
  const presentingTools = useRef(false);
  async function tools(pending = "", connected = online) {
    if (presentingTools.current) return;
    presentingTools.current = true;
    try {
      const action = await bridge.tools(pending);
      if (!action) return;
      if (connected) {
        generation.current++;
        await bridge.disconnect();
        setMode("idle");
        setSharing(false);
        setItems([]);
        setFilesOnly(false);
      }
      setSection(action === "Back up Photos" ? 0 : 2);
      pendingTool.current = action;
      await start();
    } catch (e) {
      Alert.alert("Unable to open Tools", e instanceof Error ? e.message : "Try again.");
    } finally {
      presentingTools.current = false;
    }
  }
  const universal = useRef(false);
  async function start(all = false) {
    universal.current = all;
    if (all) setSection(0);
    if (!permission?.granted && !(await request()).granted) {
      pendingTool.current = "";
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
    pendingTool.current = "";
    generation.current++;
    setItems([]);
    setChoosing(false);
    setReceiving(false);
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
      if (universal.current) {
        const pc = qr.match(/^https:\/\/([0-9.]+):/)?.[1];
        if (!pc) throw new Error("Scan the current Windows code.");
        const accepted = await new Promise<boolean>((resolve) =>
          Alert.alert("Sync with " + pc + "?",
            "Share your Photos library, albums and Luma folder. Export contacts and calendar events (one year each way). Enable clipboard shortcuts for 15 minutes. Originals stay on demand. Screen, camera, microphone and remote control stay off.",
            [{text:"Cancel",style:"cancel",onPress:()=>resolve(false)},
             {text:"Sync all",onPress:()=>resolve(true)}]));
        if (run !== generation.current) return;
        if (!accepted) { stop(); return; }
      }
      setFilesOnly(files);
      const n = await bridge.connect(qr, files, quick);
      if (run !== generation.current) return;
      setHost(qr.split("/")[2].split(":")[0]);
      setCount(n);
      if (universal.current) {
        const missed = await bridge.syncAll();
        if (run !== generation.current) return;
        setSharing(!missed.includes("Files"));
        if (missed.length) Alert.alert("Some items skipped", missed.join(", ") + ". Check permissions and retry in Tools.");
      }
      setMode("online");
      setStatus(
        files
          ? "Ready to transfer files."
          : "Open a photo on Windows or send a selection here.",
      );
      if (pendingTool.current) {
        const next = pendingTool.current;
        pendingTool.current = "";
        requestAnimationFrame(() => {
          if (run === generation.current) void tools(next, true);
        });
      }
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
          setReceiving(allow);
          const done = await bridge.receiveDocuments(allow);
          if (run === generation.current) setReceiving(false);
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
  async function add(media: boolean) {
    const run = generation.current;
    setChoosing(true);
    try {
      const batch = await bridge.stage(media);
      if (run === generation.current) setItems((old) => old.concat(batch));
    } catch {
      if (run === generation.current)
        setStatus("Could not open the picker. Try again.");
    } finally {
      if (run === generation.current) setChoosing(false);
    }
  }
  async function sendBatch() {
    if (!items.length || sending) return;
    const run = generation.current,
      pending = items.slice();
    let sent = 0;
    setSending(true);
    setStatus("Sending " + items.length + " items…");
    async function worker() {
      while (run === generation.current) {
        const item = pending.shift();
        if (!item) return;
        try {
          await bridge.sendItem(item.id);
          if (run !== generation.current) return;
          sent++;
          setItems((old) => old.filter((x) => x.id !== item.id));
          setStatus("Sent " + sent + " of " + items.length);
        } catch {
          /* Keep failed items for retry. */
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    if (run !== generation.current) return;
    setSending(false);
    setStatus(
      sent === items.length
        ? "Sent " + sent + " to Downloads → Luma."
        : "Sent " +
            sent +
            " of " +
            items.length +
            ". Tap Send to retry the rest.",
    );
  }
  const disabled =
    sending || receiving || choosing || (online && quick && !items.length);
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
        {(online || mode==="idle") && <Pressable accessibilityLabel="Tools" hitSlop={10} onPress={()=>void tools()} disabled={sending || choosing || receiving} style={[s.status,{marginRight:8}]}><Text style={s.statusLabel}>Tools</Text></Pressable>}
        <View style={s.status}>
          <Icon name={online ? "wifi" : "lock.shield"} size={14} />
          <Text style={s.statusLabel}>
            {online ? "Connected" : "Local Wi-Fi"}
          </Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={s.content}>
        {(mode === "idle" || online) && (
          <Modes
            index={section}
            change={setSection}
            limited={filesOnly}
            locked={sending || choosing || receiving}
            reduce={reduce}
          />
        )}
        <Text style={s.title}>
          {online
            ? quick
              ? "Send/Receive"
              : files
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
            ? quick
              ? "Add photos, videos or files, then tap Send. Incoming items go to On My iPhone → Luma."
              : files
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
        {online && quick ? (
          <View style={{ gap: 12, marginVertical: 8 }}>
            <View style={{ flexDirection: "row", gap: 10 }}>
              {["Photos & videos", "Files"].map((label, i) => (
                <Pressable
                  key={label}
                  disabled={sending || receiving || choosing}
                  onPress={() => void add(!i)}
                  style={({ pressed }) => [s.add, pressed && { opacity: 0.6 }]}
                >
                  <Icon name={i ? "folder.badge.plus" : "photo.on.rectangle"} />
                  <Text style={[s.label, { fontSize: 14 }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
            {sending || receiving ? (
              <Flow incoming={receiving} reduce={reduce} />
            ) : null}
            <Text style={s.small}>
              {receiving
                ? "Receiving…"
                : items.length
                  ? items.length + " selected"
                  : "Ready to receive"}
            </Text>
            {items.map((item) => (
              <View key={item.id} style={s.item}>
                <Icon
                  name={
                    item.kind === "video"
                      ? "video"
                      : item.kind === "photo"
                        ? "photo"
                        : "doc"
                  }
                  size={19}
                />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  style={{ flex: 1, color: "white" }}
                >
                  {item.name}
                </Text>
                <Pressable
                  accessibilityLabel={"Remove " + item.name}
                  disabled={sending}
                  hitSlop={10}
                  onPress={() => {
                    void bridge.discard(item.id);
                    setItems((old) => old.filter((x) => x.id !== item.id));
                  }}
                >
                  <Icon name="xmark.circle.fill" color="#aab4bf" />
                </Pressable>
              </View>
            ))}
          </View>
        ) : online && files ? (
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
                  <View style={s.wave} />
                  <View style={[s.wave, s.topWave]} />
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
                : quick
                  ? "Only items you choose are sent. No library sync."
                  : files
                    ? "Files only. Photos access is not required."
                    : "Your paired PC can browse Photos and save originals until you disconnect."}
            </Text>
          </View>
        </View>
      </ScrollView>
      {mode === "idle" && (
        <Pressable accessibilityRole="button" onPress={() => void start(true)}
          style={({pressed}) => ({alignSelf:"center",flexDirection:"row",alignItems:"center",gap:8,padding:12,opacity:pressed ? 0.6 : 1})}>
          <Icon name="qrcode.viewfinder" size={18} />
          <Text style={s.label}>Sync all with one code</Text>
        </Pressable>
      )}
      {mode !== "busy" && mode !== "scan" && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: sending || receiving, disabled }}
          disabled={disabled}
          style={({ pressed }) => [
            s.primary,
            { opacity: pressed || disabled ? 0.55 : 1 },
          ]}
          onPress={
            online
              ? quick
                ? sendBatch
                : files
                  ? () => void documents()
                  : select
              : () => void start()
          }
        >
          {sending || receiving ? (
            <ActivityIndicator color="#0b2423" />
          ) : (
            <Icon
              name={
                online
                  ? quick
                    ? "arrow.up"
                    : files
                      ? "doc"
                      : "photo.on.rectangle"
                  : "qrcode.viewfinder"
              }
              color="#0b2423"
            />
          )}
          <Text style={s.button}>
            {online
              ? receiving
                ? "Receiving…"
                : sending
                  ? "Sending…"
                  : quick
                    ? "Send" + (items.length ? " (" + items.length + ")" : "")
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
    backgroundColor: "#ffffff09",
    borderRadius: 32,
    borderCurve: "continuous",
    padding: 4,
    marginBottom: 6,
  },
  lens: { flex: 1, borderRadius: 27, borderCurve: "continuous" },
  tab: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    minHeight: 54,
    paddingHorizontal: 4,
  },
  flow: { alignItems: "center", justifyContent: "center", height: 34 },
  add: {
    flex: 1,
    paddingVertical: 18,
    borderRadius: 22,
    borderCurve: "continuous",
    backgroundColor: "#ffffff0d",
    alignItems: "center",
    gap: 8,
  },
  item: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 8,
  },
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
    backgroundColor: "#83efd511",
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
  content: { flexGrow: 1, gap: 12, paddingVertical: 8 },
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
    borderCurve: "continuous",
    justifyContent: "center",
    alignItems: "center",
    marginVertical: 12,
  },
  wave: {
    position: "absolute",
    bottom: -158,
    left: "-12%",
    width: "165%",
    height: 300,
    borderRadius: "50%",
    transform: [{ rotate: "-19deg" }],
    backgroundImage: "linear-gradient(175deg, #56f4ca60, #46c1ce00 43%)",
  },
  topWave: {
    top: -177,
    left: "-51%",

    backgroundImage: "linear-gradient(5deg, #8eacff55, #a9b7ff00 40%)",
  },
  surface: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    borderRadius: 32,
    paddingHorizontal: 24,
    paddingVertical: 21,
    borderCurve: "continuous",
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
