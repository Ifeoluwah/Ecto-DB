import type { Route } from "../router";

const ITEMS: { href: string; label: string; views: Route["view"][] }[] = [
  { href: "#/altar", label: "Altar & Hex X-Ray", views: ["altar", "xray"] },
  { href: "#/ghost-diff", label: "Ghost Diff & Certificate", views: ["ghost-diff"] },
  { href: "#/seance", label: "Séance Console", views: ["seance"] },
  { href: "#/graveyard", label: "Graveyard", views: ["graveyard"] },
];

export function Nav({ route }: { route: Route }) {
  return (
    <nav aria-label="Main" className="border-b border-edge px-6">
      <ul className="flex gap-6">
        {ITEMS.map((item) => {
          const active = item.views.includes(route.view);
          return (
            <li key={item.href}>
              <a
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-block border-b-2 py-3 text-sm font-medium ${
                  active ? "border-ghost text-bone" : "border-transparent text-ash hover:text-bone"
                }`}
              >
                {item.label}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
