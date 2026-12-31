import { useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';

import { formatMoney } from '@/lib/numbers';
import { colors, spacing } from '@/theme';

import { Txt } from './base';

export interface ChartPoint { key: string; label: string; value: number; secondary?: number }

/** ₺ ekseni için kısa yazım: 1250000 kuruş -> "12,5B" */
export function shortMoney(kurus: number): string {
  const lira = kurus / 100;
  const abs = Math.abs(lira);
  const cut = (n: number) => n.toFixed(Math.abs(n) < 10 && n % 1 !== 0 ? 1 : 0).replace('.', ',');
  return abs >= 1e6 ? `${cut(lira / 1e6)}M` : abs >= 1e3 ? `${cut(lira / 1e3)}B` : cut(lira);
}
function niceMax(value: number): number {
  if (value <= 0) return 100;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].map((m) => m * power).find((m) => m >= value)!;
}

const HEIGHT = 190;
const LEFT = 42;
const BOTTOM = 22;
const TOP = 8;
/** Web'de SVG metni tarayıcının serifli yazı tipine düşer. */
const FONT = Platform.OS === 'web' ? 'system-ui, sans-serif' : undefined;

/**
 * Tek eksenli çubuk ya da çizgi grafik. Bir noktaya dokununca değeri üstte yazar.
 * `secondary` verilirse aynı ölçekte ikinci seri çizilir (ör. kâr).
 */
export function TrendChart({ points, type = 'bar', seriesLabel, secondaryLabel, format = formatMoney, formatAxis = shortMoney }: {
  points: ChartPoint[]; type?: 'bar' | 'line'; seriesLabel: string; secondaryLabel?: string; format?: (value: number) => string; /** Tutar olmayan serilerde eksen yazısı */ formatAxis?: (value: number) => string;
}) {
  const [width, setWidth] = useState(0);
  const [selectedKey, setSelected] = useState<string | null>(null);
  const selected = points.find((p) => p.key === selectedKey) ?? null;
  const values = points.flatMap((p) => (secondaryLabel ? [p.value, p.secondary ?? 0] : [p.value]));
  const max = niceMax(Math.max(0, ...values));
  const min = Math.min(0, ...values) < 0 ? -niceMax(-Math.min(...values)) : 0;
  const plotW = Math.max(0, width - LEFT);
  const plotH = HEIGHT - TOP - BOTTOM;
  const y = (v: number) => TOP + ((max - v) / (max - min)) * plotH;
  const slot = plotW / Math.max(points.length, 1);
  const x = (i: number) => LEFT + slot * (i + 0.5);
  const every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(plotW / 42))));
  const ticks = min < 0 ? [min, 0, max] : [0, max / 2, max];
  const barW = Math.min(26, Math.max(2, slot * (secondaryLabel ? 0.36 : 0.62)));
  const path = (pick: (p: ChartPoint) => number) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(pick(p))}`).join(' ');
  const total = points.reduce((t, p) => t + p.value, 0);
  const totalSecondary = points.reduce((t, p) => t + (p.secondary ?? 0), 0);
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessibilityLabel={`${seriesLabel} grafiği, toplam ${format(total)}`}>
      <View style={styles.legend}>
        <Legend color={colors.primary} label={seriesLabel} value={format(selected ? selected.value : total)} />
        {secondaryLabel ? <Legend color={colors.success} label={secondaryLabel} value={format(selected ? (selected.secondary ?? 0) : totalSecondary)} /> : null}
        <Txt variant="small">{selected ? selected.label : 'Toplam'}</Txt>
      </View>
      {width > 0 ? (
        <View>
        <Svg width={width} height={HEIGHT}>
          {ticks.map((t) => (
            <G key={t}>
              <Line x1={LEFT} x2={width} y1={y(t)} y2={y(t)} stroke={colors.border} strokeWidth={1} />
              <SvgText x={LEFT - 6} y={y(t) + 4} fontSize={11} fontFamily={FONT} fill={colors.textMuted} textAnchor="end">{formatAxis(t)}</SvgText>
            </G>
          ))}
          {selected ? <Rect x={x(points.indexOf(selected)) - slot / 2} y={TOP} width={slot} height={plotH} fill={colors.primarySoft} /> : null}
          {type === 'bar' ? points.map((p, i) => (
            <G key={p.key}>
              <Bar x={x(i) - (secondaryLabel ? barW + 1 : barW / 2)} w={barW} from={y(0)} to={y(p.value)} color={colors.primary} />
              {secondaryLabel ? <Bar x={x(i) + 1} w={barW} from={y(0)} to={y(p.secondary ?? 0)} color={colors.success} /> : null}
            </G>
          )) : (
            <>
              <Path d={path((p) => p.value)} stroke={colors.primary} strokeWidth={2.5} fill="none" strokeLinejoin="round" />
              {secondaryLabel ? <Path d={path((p) => p.secondary ?? 0)} stroke={colors.success} strokeWidth={2.5} fill="none" strokeLinejoin="round" /> : null}
              {points.length <= 31 ? points.map((p, i) => <Circle key={p.key} cx={x(i)} cy={y(p.value)} r={3} fill={colors.primary} />) : null}
            </>
          )}
          {points.map((p, i) => (i % every === 0 ? <SvgText key={p.key} x={Math.min(x(i), width - 16)} y={HEIGHT - 6} fontSize={11} fontFamily={FONT} fill={colors.textMuted} textAnchor="middle">{p.label}</SvgText> : null))}
        </Svg>
        <View style={styles.targets}>
          {points.map((p) => <Pressable key={p.key} style={styles.target} accessibilityRole="button" accessibilityLabel={`${p.label}: ${format(p.value)}${secondaryLabel ? `, ${secondaryLabel} ${format(p.secondary ?? 0)}` : ''}`} onPress={() => setSelected(p.key === selectedKey ? null : p.key)} />)}
        </View>
        </View>
      ) : <View style={{ height: HEIGHT }} />}
    </View>
  );
}
const Bar = ({ x, w, from, to, color }: { x: number; w: number; from: number; to: number; color: string }) => {
  const h = Math.abs(from - to);
  return h < 0.5 ? null : <Rect x={x} y={Math.min(from, to)} width={w} height={h} rx={Math.min(3, w / 2, h / 2)} fill={color} />;
};
const Legend = ({ color, label, value }: { color: string; label: string; value: string }) => (
  <View style={styles.legendItem}>
    <View style={[styles.dot, { backgroundColor: color }]} />
    <Txt variant="small">{label}</Txt>
    <Txt variant="strong">{value}</Txt>
  </View>
);

/** Dağılım: sıralı yatay çubuklar, tutar ve yüzde. Negatif paylar yüzdesiz gösterilir. */
export function ShareBars({ items, format = formatMoney }: { items: { key: string; label: string; value: number; color?: string; hint?: string }[]; format?: (value: number) => string }) {
  const total = items.reduce((t, i) => t + Math.max(0, i.value), 0);
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <View style={{ gap: spacing.md }}>
      {items.map((item) => (
        <View key={item.key} style={{ gap: 5 }}>
          <View style={styles.shareRow}>
            <Txt numberOfLines={1} style={{ flex: 1 }}>{item.label}</Txt>
            <Txt variant="strong">{format(item.value)}</Txt>
            <Txt variant="small" style={styles.percent}>{item.hint ?? (total > 0 && item.value > 0 ? `%${Math.round((item.value / total) * 100)}` : '')}</Txt>
          </View>
          <View style={styles.track}><View style={[styles.fill, { width: `${Math.max(0, (item.value / max) * 100)}%`, backgroundColor: item.color ?? colors.primary }]} /></View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, alignItems: 'center', marginBottom: spacing.sm },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  targets: { position: 'absolute', top: 0, bottom: 0, left: LEFT, right: 0, flexDirection: 'row' },
  target: { flex: 1 },
  shareRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  percent: { minWidth: 38, textAlign: 'right' },
  track: { height: 8, borderRadius: 4, backgroundColor: '#EEF1F6', overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4 },
});
