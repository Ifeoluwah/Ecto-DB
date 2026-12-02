import { StatusBadges } from "./StatusBadges";

export function Header() {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-edge px-6 py-4">
      <a href="#/altar" className="font-sans text-xl font-bold tracking-[0.3em] text-bone">
        LAZARUS <span className="text-ghost">DB</span>
      </a>
      <StatusBadges />
    </header>
  );
}
