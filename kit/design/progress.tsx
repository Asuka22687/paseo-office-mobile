import type { PluginTheme } from "../../host/contract";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { blockColors, blockOf, ink, line, Meter, type } from "./look";
import { IconButton } from "./ui";
import { t } from "../../core/shared/words";

function duration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? t("{0}s", s) : t("{0}m{1}", Math.floor(s / 60), (s % 60 ? t(" {0}s", s % 60) : ""));
}

function estimate(elapsed: number, expected: number) {
  const ratio = elapsed / Math.max(expected, 1);
  // Stay below completion while the worker is still busy.
  const percent = Math.round(ratio <= 1 ? 3 + 87 * ratio : 97 - 7 / ratio);
  const left = Math.max(1, Math.ceil(expected - elapsed));
  const remaining = ratio > 1.15 ? t("Taking longer than expected") :
    left <= 3 ? t("Almost done") : t("About {0} left", duration(left > 15 ? Math.ceil(left / 5) * 5 : left));
  return { percent, remaining };
}

export function ViewerProgress({ theme, label, seconds, transfer, centered = false, onCancel }: {
  theme: PluginTheme;
  label: string;
  seconds: number;
  transfer?: { received: number; total: number } | null;
  centered?: boolean;
  onCancel?(): void;
}) {
  const [started] = useState(() => Date.now());
  const [time, setTime] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTime((Date.now() - started) / 1000), 500);
    return () => clearInterval(timer);
  }, [started]);
  const { percent, remaining } = estimate(time, seconds);
  const measured = transfer && transfer.total > 0;
  const overdue = !measured && time > seconds * 1.15;
  const value = measured ? Math.min(99, Math.floor(100 * transfer.received / transfer.total)) : percent;
  const status = measured ? (transfer.received >= transfer.total ? t("Checking file") :
      (transfer.received / 1048576).toFixed(1) + " / " + (transfer.total / 1048576).toFixed(1) + " MB") : remaining;
  return <ProgressCard theme={theme} centered={centered} label={label} elapsed={time}
    value={overdue ? null : value} status={status} measured={!!measured} onCancel={onCancel} />;
}

interface Timeline {
  snapshot(): { label: string; elapsed: number; percent: number | null; track: number; remaining: number | null; detail: string };
}

// Only this small card ticks. Neither the preview nor the WebView rerenders per chunk.
export function TimelineProgress({ theme, timeline, preview, onCancel }: { theme: PluginTheme; timeline: Timeline; preview?: ReactNode; onCancel?(): void }) {
  const [room, setRoom] = useState(false);
  const [sample, setSample] = useState(() => timeline.snapshot());
  useEffect(() => {
    const timer = setInterval(() => setSample(timeline.snapshot()), 400);
    return () => clearInterval(timer);
  }, [timeline]);
  const { label, elapsed, percent, track, remaining, detail } = sample;
  const status = remaining === null ? "" : t("About {0} left", duration(Math.ceil(remaining)));
  return (
    <View style={{ flex: 1, padding: 16, justifyContent: "center", alignItems: "center", gap: 12, backgroundColor: blockColors(theme.colors).ground }}
      onLayout={preview ? event => setRoom(event.nativeEvent.layout.height >= 620) : undefined}>
      {room && preview}
      <ProgressCard theme={theme} label={label} elapsed={elapsed} value={percent} status={status}
        detail={detail} track={track} onCancel={onCancel} />
    </View>
  );
}

function ProgressCard({ theme, label, elapsed, value, status, detail, measured, centered, track = value, onCancel }: {
  theme: PluginTheme; label: string; elapsed: number; value: number | null; status: string;
  detail?: string; measured?: boolean; centered?: boolean; track?: number | null; onCancel?(): void;
}) {
  const c = theme.colors, size = type(theme), small = { fontSize: size.small, color: c.foregroundMuted };
  const content = (
    <View accessibilityRole="progressbar" accessibilityLabel={label}
      accessibilityValue={value === null ? { text: status } : { min: 0, max: 100, now: value, text: status }}
      style={{ width: "100%", maxWidth: 400, alignSelf: "center", padding: 16, gap: 10,
        borderRadius: blockOf(true).outer, backgroundColor: blockColors(c).rest }}>
      <View style={{ ...line, gap: 10, minHeight: 22 }}>
        <Text style={{ flex: 1, fontWeight: "600", color: c.foreground, fontSize: size.text }}>{label}</Text>
        {value === null ? <ActivityIndicator color={ink(c)} /> :
          <Text style={{ color: c.foreground, fontWeight: "600", fontSize: size.text }}>{(measured ? "" : detail ? t("Total about ") : t("About ")) + value + "%"}</Text>}
      </View>
      {detail && <Text style={small}>{detail}</Text>}
      {track !== null && <Meter colors={c} share={track / 100} thick={6} />}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 6 }}>
        <Text style={small}>{status}</Text>
        <Text style={small}>{t("{0} elapsed", duration(Math.floor(elapsed)))}</Text>
      </View>
      {onCancel && <View style={{ alignSelf: "center" }}>
        <IconButton theme={theme} compact showLabel icon="X" label={t("Cancel")} onPress={onCancel} />
      </View>}
    </View>
  );
  return centered ? <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: 18 }}>{content}</View> : content;
}
