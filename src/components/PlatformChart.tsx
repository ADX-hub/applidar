import { Bar, BarChart, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Application } from '../lib/data'

/** Applications per platform. Every bar is labelled, so the values are readable without colour or hover. */
export default function PlatformChart({ apps }: { apps: Application[] }) {
  const counts = new Map<string, number>()
  for (const a of apps) counts.set(a.platform, (counts.get(a.platform) ?? 0) + 1)
  const data = [...counts].map(([platform, count]) => ({ platform, count })).sort((a, b) => b.count - a.count)
  if (!data.length) return <p className="text-sm text-muted">Nothing to show yet.</p>
  return (
    <div role="img" aria-label={`Applications by platform: ${data.map((d) => `${d.platform} ${d.count}`).join(', ')}`}>
      <ResponsiveContainer width="100%" height={data.length * 34 + 8}>
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 36, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <XAxis type="number" hide domain={[0, 'dataMax']} />
          <YAxis type="category" dataKey="platform" width={124} axisLine={false} tickLine={false} tick={{ fill: 'var(--muted)', fontSize: 13 }} />
          <Tooltip
            cursor={{ fill: 'var(--line)', opacity: 0.4 }}
            formatter={(v) => [`${v} (${Math.round((Number(v) / apps.length) * 100)}%)`, 'Applications']}
            contentStyle={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 6, fontSize: 13 }}
            labelStyle={{ color: 'var(--ink)', fontWeight: 600 }} itemStyle={{ color: 'var(--ink)' }}
          />
          <Bar dataKey="count" fill="var(--series-1)" barSize={18} radius={[0, 4, 4, 0]} isAnimationActive={false}>
            <LabelList dataKey="count" position="right" fill="var(--ink)" fontSize={13} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
