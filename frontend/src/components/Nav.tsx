import { xrayHref, type Route } from "../router";

const ITEMS: { href: string; label: string; views: Route["view"][] }[] = [
  { href: "#/altar", label: "Altar & Hex X-Ray", views: ["altar", "xray", "project", "project-file"] },
  { href: "#/ghost-diff", label: "Ghost Diff & Certificate", views: ["ghost-diff"] },
  { href: "#/seance", label: "Séance Console", views: ["seance"] },
  { href: "#/graveyard", label: "Graveyard", views: ["graveyard"] },
];

export function Nav({ route, current = null }: { route: Route; current?: string | null }) {
  return (
    <nav aria-label="Main">
      <ul className="flex gap-6">
        {ITEMS.map((item) => {
          const active = item.views.includes(route.view);
          // "Altar & Hex X-Ray" returns to the current resurrection's X-Ray; the Altar when there is none.
          const href = item.href === "#/altar" && current ? xrayHref(current) : item.href;
          return (
            <li key={item.href}>
              <a
                href={href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex h-14 items-center whitespace-nowrap border-b-2 text-sm font-medium ${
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
