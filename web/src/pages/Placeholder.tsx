interface PlaceholderProps {
  title: string;
  note: string;
}

// FE1 占位页：FE2–FE4 逐个替换为真实页面。保留统一 h1 供 E2E 断言。
export default function Placeholder({ title, note }: PlaceholderProps) {
  return (
    <section className="space-y-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-slate-600 dark:text-slate-300">{note}</p>
      <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-400 dark:border-slate-700">
        页面骨架已就位，数据接入待后续里程碑。
      </div>
    </section>
  );
}
