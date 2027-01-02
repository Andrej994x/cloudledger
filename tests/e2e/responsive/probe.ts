import type { Page } from "@playwright/test";

/**
 * Layout defects a person would hit at the current viewport. Every rule describes something
 * that cannot be reached, read or operated; styling preferences are not measured here.
 */
export type ProblemKind =
  /** The page itself scrolls sideways. */
  | "page-overflow"
  /** Content lies outside the viewport and nothing scrolls to it. */
  | "offscreen"
  /** Text or a control is cut off by a box that cannot scroll and shows no ellipsis. */
  | "clipped"
  /** A control cannot be clicked: something else covers it, or it cannot be scrolled to. */
  | "covered"
  /** A word broken into single letters because its column has no room. */
  | "squeezed"
  /** Shortened text whose full value is neither a title nor reachable otherwise. */
  | "truncated"
  /** Smaller than WCAG 2.5.8 allows (24×24 CSS px, or not enough space around it). */
  | "small-target"
  /** A sideways-scrolling area the keyboard cannot reach. */
  | "keyboard-scroll"
  /** A table column removed at this width without telling the user. */
  | "hidden-column";

export interface Problem {
  kind: ProblemKind;
  detail: string;
}

export interface Probe {
  problems: Problem[];
  /** Controls below the preferred 44×44 CSS px, counted on touch viewports only. */
  below44: number;
  controls: number;
  minFont: number;
  mainWidth: number;
}

export async function probe(page: Page, touch: boolean): Promise<Probe> {
  return page.evaluate((isTouch) => {
    const problems: Problem[] = [];
    type Problem = { kind: string; detail: string };
    const vw = document.documentElement.clientWidth;
    const EPS = 1.5;
    const text = (el: Element) =>
      (el.getAttribute("aria-label") || el.textContent || "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 60);
    const name = (el: Element) => {
      const slot = el.getAttribute("data-slot") ?? el.getAttribute("data-testid");
      const near = el.closest("[data-testid],[role=dialog],nav,header,section[aria-label]");
      return `${el.tagName.toLowerCase()}${slot ? `[${slot}]` : ""} “${text(el)}”${
        near && near !== el
          ? ` in ${near.getAttribute("data-testid") ?? near.getAttribute("aria-label") ?? near.tagName.toLowerCase()}`
          : ""
      }`;
    };
    const add = (kind: string, detail: string) => {
      if (!problems.some((p) => p.kind === kind && p.detail === detail))
        problems.push({ kind, detail });
    };

    // An open dialog, sheet or menu makes everything behind it inert; only it is measured then.
    const layers = [
      ...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]"),
    ].filter((d) => d.getAttribute("data-state") !== "closed" && d.checkVisibility());
    const root =
      layers.filter((l) => !layers.some((o) => o !== l && o.contains(l))).at(-1) ?? document.body;

    if (root !== document.body) {
      const box = root.getBoundingClientRect();
      const out = Math.max(-box.left, -box.top, box.right - vw, box.bottom - window.innerHeight);
      if (out > EPS) add("offscreen", `the open layer leaves the screen by ${Math.round(out)}px`);
    }

    const pageWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (pageWidth - vw > EPS)
      add("page-overflow", `page is ${Math.round(pageWidth - vw)}px too wide`);

    const skip = (el: Element) =>
      !!el.closest(
        ".sr-only,[aria-hidden=true],.react-flow,.recharts-wrapper,[data-sonner-toaster],nextjs-portal,script,style,template,noscript,option",
      );
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      // Also false inside a closed <details>, which keeps the size of its content.
      return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    const scrolls = (cs: CSSStyleDeclaration, axis: "X" | "Y") =>
      ["auto", "scroll"].includes(axis === "X" ? cs.overflowX : cs.overflowY);
    const clips = (cs: CSSStyleDeclaration, axis: "X" | "Y") =>
      ["hidden", "clip"].includes(axis === "X" ? cs.overflowX : cs.overflowY);

    const CONTROL =
      "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=menuitem],[role=radio],[role=checkbox],[role=combobox],[role=switch]";
    const all = [...root.querySelectorAll<HTMLElement>("*")].filter((el) => !skip(el));
    let minFont = 99;

    for (const el of all) {
      const ownText = [...el.childNodes].some(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim(),
      );
      const control = el.matches(CONTROL);
      if (!ownText && !control) continue;
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      if (ownText) minFont = Math.min(minFont, parseFloat(cs.fontSize));

      if (ownText && /\S{5}/.test(el.textContent!)) {
        const r = el.getBoundingClientRect();
        const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
        if (r.width < parseFloat(cs.fontSize) * 2.5 && r.height > line * 2.5)
          add("squeezed", `${name(el)} is ${Math.round(r.width)}px wide`);
      }

      // Its own box cuts the text.
      if (ownText && !el.matches("input,select,textarea")) {
        const ellipsis = cs.textOverflow === "ellipsis" || cs.webkitLineClamp !== "none";
        const cutX = clips(cs, "X") && el.scrollWidth - el.clientWidth > EPS;
        const cutY = clips(cs, "Y") && el.scrollHeight - el.clientHeight > 3;
        if (cutX || cutY) {
          if (!ellipsis) add("clipped", name(el));
          else {
            const titled = el.closest("[title]") ?? el.querySelector("[title]");
            // A link or row that opens the record, or a control that lists it, shows the value.
            const opens = el.closest(
              "a[href],button,[role=option],[role=combobox],tr.cursor-pointer",
            );
            if (!titled && !opens) add("truncated", name(el));
          }
        }
      }

      // The text of a squeezed button runs over its neighbours.
      if (control && cs.display !== "inline" && !clips(cs, "X") && !scrolls(cs, "X")) {
        const right = el.getBoundingClientRect().right;
        const spills = [el, ...el.querySelectorAll<HTMLElement>("*")].some((t) =>
          [...t.childNodes].some((n) => {
            if (n.nodeType !== Node.TEXT_NODE || !n.textContent!.trim() || skip(t)) return false;
            if (getComputedStyle(t).position === "absolute" || !visible(t)) return false;
            const range = document.createRange();
            range.selectNodeContents(n);
            let clip: Element | null = t;
            while (clip && clip !== el && !clips(getComputedStyle(clip), "X"))
              clip = clip.parentElement;
            if (clip === el) clip = null;
            const end = clip
              ? clip.getBoundingClientRect().right
              : range.getBoundingClientRect().right;
            return end - right > EPS;
          }),
        );
        if (spills) add("clipped", `${name(el)} is wider than its button`);
      }

      // A box around it cuts it, or it leaves the viewport with nothing to scroll.
      const r = el.getBoundingClientRect();
      let reachable = false;
      for (
        let p: HTMLElement | null = el.parentElement;
        p && p !== document.body;
        p = p.parentElement
      ) {
        const ps = getComputedStyle(p);
        if (scrolls(ps, "X")) {
          reachable = true;
          break;
        }
        if (clips(ps, "X")) {
          const pr = p.getBoundingClientRect();
          if (r.right - pr.right > EPS || pr.left - r.left > EPS) {
            if (ps.textOverflow !== "ellipsis") add("clipped", `${name(el)} by its container`);
            reachable = true;
            break;
          }
        }
        if (ps.position === "fixed") break;
      }
      if (!reachable && (r.right - vw > EPS || r.left < -EPS))
        add(
          "offscreen",
          `${name(el)} ${Math.round(Math.max(r.right - vw, -r.left))}px outside the screen`,
        );
    }

    // Sideways-scrolling areas must be reachable with the keyboard.
    for (const el of all) {
      const cs = getComputedStyle(el);
      if (!scrolls(cs, "X") || el.scrollWidth - el.clientWidth <= EPS || !visible(el)) continue;
      if (
        el.tabIndex >= 0 ||
        el.querySelector("a[href],button,input,select,textarea,[tabindex='0']")
      )
        continue;
      add("keyboard-scroll", name(el));
    }

    for (const th of root.querySelectorAll("th"))
      if (getComputedStyle(th).display === "none" && th.closest("table")!.checkVisibility())
        add("hidden-column", text(th));

    // Every enabled control must receive a click at its centre once it is scrolled to.
    const controls = all.filter(
      (el) =>
        el.matches(CONTROL) &&
        visible(el) &&
        !el.matches(":disabled,[aria-disabled=true],[data-disabled]") &&
        getComputedStyle(el).pointerEvents !== "none",
    );
    const scrolled: [Element, number, number][] = [];
    for (const el of [document.documentElement, ...root.querySelectorAll("*"), root])
      if (el.scrollTop || el.scrollLeft) scrolled.push([el, el.scrollLeft, el.scrollTop]);
    const rects = controls.map((el) => el.getBoundingClientRect());
    // The header of a page and the buttons of a long dialog stay while the rest scrolls, so what
    // is next to or behind them now can be moved away.
    const stays = controls.map(
      (el) => el.closest("[data-sticky-header],[data-sticky-footer]") !== null,
    );
    let below44 = 0;
    controls.forEach((el, i) => {
      const r = rects[i]!;
      if (isTouch && (r.width < 43.5 || r.height < 43.5)) below44++;
      const inline =
        getComputedStyle(el).display === "inline" &&
        [...(el.parentElement?.childNodes ?? [])].some(
          (n) => n !== el && n.textContent!.trim().length > 0,
        );
      if ((r.width < 23.5 || r.height < 23.5) && !inline) {
        // WCAG 2.5.8 spacing exception: a 24 px circle on it touches no other target.
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const near = rects.findIndex((o, j) => {
          if (j === i || el.contains(controls[j]!) || controls[j]!.contains(el)) return false;
          if (stays[i] !== stays[j]) return false;
          const dx = Math.max(o.left - cx, 0, cx - o.right);
          const dy = Math.max(o.top - cy, 0, cy - o.bottom);
          const small = o.width < 23.5 || o.height < 23.5;
          return small
            ? Math.hypot(o.left + o.width / 2 - cx, o.top + o.height / 2 - cy) < 24
            : Math.hypot(dx, dy) < 12;
        });
        if (near >= 0)
          add(
            "small-target",
            `${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}, next to ${name(controls[near]!)}`,
          );
      }
      // A click at the centre; a link that wraps over lines has empty corners: its first line.
      const hits = (): Element | "outside" | null => {
        const box = el.getClientRects()[0] ?? el.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        if (x < 0 || y < 0 || x > vw || y > window.innerHeight) return "outside";
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
        const label = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if ((label && label.contains(hit)) || hit.closest("[data-sonner-toaster]")) return null;
        return hit;
      };
      // Scrolling to each control in turn is slow, so only where the current position fails.
      let hit = hits();
      if (hit) {
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        hit = hits();
      }
      if (hit === "outside") add("covered", `${name(el)} cannot be scrolled to`);
      else if (hit) add("covered", `${name(el)} is covered by ${name(hit)}`);
    });
    for (const el of [document.documentElement, ...root.querySelectorAll("*")])
      if (el.scrollTop || el.scrollLeft) {
        el.scrollTop = 0;
        el.scrollLeft = 0;
      }
    for (const [el, left, top] of scrolled) {
      el.scrollLeft = left;
      el.scrollTop = top;
    }

    return {
      problems,
      below44,
      controls: controls.length,
      minFont,
      mainWidth: Math.round(document.querySelector("main")?.getBoundingClientRect().width ?? 0),
    } as never;
  }, touch);
}
