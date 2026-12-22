import { Logo } from "@/components/shared/logo";
import { Container, SiteLink } from "./parts";
import { FOOTER } from "./site-links";

export function SiteFooter() {
  return (
    <footer className="border-t bg-surface">
      <Container className="grid gap-x-10 gap-y-12 py-14 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:py-16">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-muted-foreground">
            Read-only cloud visibility for teams that look after many clients. Works with Microsoft
            Azure today.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4">
          {FOOTER.map((c) => (
            <nav key={c.title} aria-label={c.title}>
              <h2 className="text-sm font-semibold">{c.title}</h2>
              <ul className="mt-3 grid text-sm">
                {c.links.map((l) => (
                  <li key={l.label}>
                    <SiteLink
                      href={l.href}
                      className="flex min-h-8 items-center py-1 text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11"
                    >
                      {l.label}
                    </SiteLink>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </Container>
      <div className="border-t">
        <Container className="grid gap-3 py-6 text-xs leading-relaxed text-muted-foreground lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-10">
          <p>© {new Date().getFullYear()} CloudLedger</p>
          <p>
            Microsoft, Azure, Microsoft Defender and Microsoft Entra are trademarks of the Microsoft
            group of companies. Amazon Web Services and AWS are trademarks of Amazon.com, Inc. or
            its affiliates. Google Cloud is a trademark of Google LLC. CloudLedger is not affiliated
            with, sponsored by or endorsed by these companies.
          </p>
        </Container>
      </div>
    </footer>
  );
}
