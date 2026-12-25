import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Mail,
  Printer,
  ShieldCheck,
} from 'lucide-react';
import { FeatheredLogo } from './FeatheredLogo';

interface ChildSafetyPageProps {
  onNavigateHome?: () => void;
}

const SECTIONS = [
  { id: 'commitment', num: '01', title: 'Our Commitment to Child Safety' },
  { id: 'prohibited', num: '02', title: 'Prohibited Content and Activities' },
  { id: 'reporting', num: '03', title: 'Reporting Child Safety Concerns' },
  { id: 'moderation', num: '04', title: 'Moderation and Enforcement' },
  { id: 'cooperation', num: '05', title: 'Cooperation With Authorities' },
  { id: 'contact', num: '06', title: 'Child Safety Contact' },
  { id: 'enforcement', num: '07', title: 'Policy Enforcement' },
] as const;

const PROHIBITED_ITEMS = [
  'Creating, uploading, sharing, or distributing child sexual abuse material (CSAM).',
  'Sexual exploitation or abuse of minors.',
  'Grooming or attempting to sexually exploit children.',
  'Sexualized content involving minors.',
  'Soliciting, exchanging, or promoting sexual content involving children.',
  'Using Feathered to arrange or facilitate the exploitation or trafficking of children.',
];

const CONTACT_EMAIL = 'habariforum@gmail.com';
const PLATFORM_WEBSITE = 'https://featheredsocial.site';

export const ChildSafetyPage: React.FC<ChildSafetyPageProps> = ({
  onNavigateHome,
}) => {
  const navigate = useNavigate();
  const [activeSection, setActiveSection] = useState<string>('commitment');
  const [copiedEmail, setCopiedEmail] = useState(false);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Child Safety Standards — Feathered';
    window.scrollTo({ top: 0, behavior: 'auto' });

    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    const elements = SECTIONS.map((s) => document.getElementById(s.id)).filter(
      (el): el is HTMLElement => Boolean(el)
    );

    if (elements.length === 0 || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort(
            (a, b) =>
              a.boundingClientRect.top - b.boundingClientRect.top
          );
        if (visible.length > 0 && visible[0].target.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      {
        rootMargin: '-96px 0px -55% 0px',
        threshold: 0.05,
      }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const handleGoHome = () => {
    if (onNavigateHome) {
      onNavigateHome();
      return;
    }
    navigate('/');
  };

  const handleCopyEmail = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(CONTACT_EMAIL);
      } else {
        const tempInput = document.createElement('input');
        tempInput.value = CONTACT_EMAIL;
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
      }
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 2200);
    } catch {
      // Clipboard access unavailable
    }
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setActiveSection(id);
    }
  };

  return (
    <div className="min-h-screen bg-[#050B18] text-[#E2E8F0] font-sans antialiased selection:bg-[#2563EB]/30 selection:text-white">
      {/* Sticky Institutional Top Bar */}
      <header className="sticky top-0 z-40 bg-[#050B18]/90 backdrop-blur-md border-b border-[#1E293B] print:hidden">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={handleGoHome}
            className="flex items-center gap-2.5 text-left group focus:outline-none"
            aria-label="Return to Feathered home"
          >
            <div className="w-8 h-8 flex items-center justify-center shrink-0">
              <FeatheredLogo className="w-full h-full text-[#2563EB] group-hover:text-[#38BDF8] transition-colors" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-[18px] font-bold tracking-tight text-[#F8FAFC]">
                Feathered
              </span>
              <span className="hidden sm:inline text-[13px] text-[#64748B] font-medium">
                Trust &amp; Safety
              </span>
            </div>
          </button>

          <nav
            aria-label="Policy navigation"
            className="flex items-center gap-2 sm:gap-5"
          >
            <button
              type="button"
              onClick={() => navigate('/privacy')}
              className="hidden md:inline-block text-[14px] font-medium text-[#94A3B8] hover:text-[#F8FAFC] transition-colors whitespace-nowrap"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => navigate('/terms')}
              className="hidden md:inline-block text-[14px] font-medium text-[#94A3B8] hover:text-[#F8FAFC] transition-colors whitespace-nowrap"
            >
              Terms of Service
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="hidden sm:inline-flex items-center gap-1.5 text-[13px] font-medium text-[#94A3B8] hover:text-[#F8FAFC] px-3 py-1.5 rounded-lg border border-[#1E293B] hover:border-[#334155] transition-colors whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={handleGoHome}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#F8FAFC] bg-[#162137] hover:bg-[#1E293B] border border-[#1E293B] hover:border-[#334155] px-3.5 py-2 rounded-lg transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Feathered</span>
            </button>
          </nav>
        </div>
      </header>

      {/* Document Masthead */}
      <section className="border-b border-[#1E293B] bg-[#070E1F]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16">
          <div className="max-w-3xl">
            <div className="flex items-center gap-2 text-[#38BDF8] text-[12px] font-semibold uppercase tracking-[0.14em] mb-4">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Feathered Trust &amp; Safety Standards</span>
            </div>

            <h1 className="text-[30px] sm:text-[40px] lg:text-[44px] font-bold tracking-tight text-[#F8FAFC] leading-[1.15] mb-5">
              FEATHERED – CHILD SAFETY STANDARDS
            </h1>

            <p className="text-[16px] sm:text-[17px] text-[#94A3B8] leading-relaxed max-w-2xl mb-8">
              Published safety standards, prohibited conduct, reporting
              procedures, and designated compliance contact for Feathered –
              Social Network.
            </p>

            {/* Clean Metadata Row */}
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6 pt-6 border-t border-[#1E293B] text-[14px]">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#64748B] mb-1">
                  Last Updated
                </dt>
                <dd className="text-[#F8FAFC] font-medium">
                  December 25, 2026
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#64748B] mb-1">
                  Platform
                </dt>
                <dd className="text-[#F8FAFC] font-medium">
                  Feathered – Social Network
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#64748B] mb-1">
                  Child Safety Contact
                </dt>
                <dd>
                  <a
                    href={`mailto:${CONTACT_EMAIL}`}
                    className="text-[#38BDF8] hover:text-[#7DD3FC] font-medium underline underline-offset-4 decoration-[#38BDF8]/40 hover:decoration-[#7DD3FC] transition-colors"
                  >
                    {CONTACT_EMAIL}
                  </a>
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      {/* Main Content Area: Sticky Rail + Editorial Policy Document */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16">
        <div className="flex flex-col lg:flex-row gap-12 lg:gap-16 items-start">
          {/* Sticky Desktop Table of Contents & Contact Rail */}
          <aside className="hidden lg:block w-64 shrink-0 sticky top-24 space-y-8 print:hidden">
            <nav aria-label="Document sections">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#64748B] mb-4">
                Contents
              </p>
              <ol className="space-y-1 border-l border-[#1E293B]">
                {SECTIONS.map((section) => {
                  const isActive = activeSection === section.id;
                  return (
                    <li key={section.id}>
                      <button
                        type="button"
                        onClick={() => scrollToSection(section.id)}
                        className={`w-full text-left pl-4 pr-2 py-2 text-[13.5px] leading-snug -ml-px border-l transition-colors flex items-baseline gap-2.5 ${
                          isActive
                            ? 'border-[#38BDF8] text-[#F8FAFC] font-semibold'
                            : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#334155]'
                        }`}
                      >
                        <span className="font-mono text-[11px] text-[#64748B] shrink-0">
                          {section.num}
                        </span>
                        <span>{section.title}</span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>

            <div className="bg-[#0B1120] border border-[#1E293B] rounded-xl p-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#64748B] mb-2">
                Direct Safety Contact
              </p>
              <p className="text-[13px] text-[#94A3B8] leading-relaxed mb-4">
                Report suspected child exploitation, abuse, or safety compliance
                inquiries directly to our designated contact.
              </p>
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="w-full inline-flex items-center justify-center gap-2 text-[13px] font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] px-3.5 py-2.5 rounded-lg transition-colors mb-2"
              >
                <Mail className="w-4 h-4 shrink-0" />
                <span>Email Safety Team</span>
              </a>
              <button
                type="button"
                onClick={handleCopyEmail}
                className="w-full inline-flex items-center justify-center gap-2 text-[12.5px] font-medium text-[#CBD5E1] hover:text-white bg-[#0F172A] hover:bg-[#162137] border border-[#1E293B] px-3 py-2 rounded-lg transition-colors"
              >
                {copiedEmail ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#34D399]" />
                    <span className="text-[#34D399]">Email copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-[#94A3B8]" />
                    <span className="truncate">{CONTACT_EMAIL}</span>
                  </>
                )}
              </button>
            </div>
          </aside>

          {/* Editorial Policy Prose Column */}
          <article className="flex-1 min-w-0 max-w-3xl">
            <div className="divide-y divide-[#1E293B]">
              {/* Section 1 */}
              <section
                id="commitment"
                className="scroll-mt-24 pb-10 sm:pb-12"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    01
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    1. Our Commitment to Child Safety
                  </h2>
                </div>
                <div className="space-y-4 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>
                    Feathered – Social Network is committed to providing a safe
                    online environment for all users, particularly children.
                  </p>
                  <p>
                    We maintain a zero-tolerance policy toward child sexual
                    abuse and exploitation (CSAE), child sexual abuse material
                    (CSAM), child grooming, and any form of exploitation or
                    abuse involving minors.
                  </p>
                </div>
              </section>

              {/* Section 2 */}
              <section
                id="prohibited"
                className="scroll-mt-24 py-10 sm:py-12"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    02
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    2. Prohibited Content and Activities
                  </h2>
                </div>
                <div className="space-y-5 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>Feathered strictly prohibits:</p>
                  <ul className="space-y-3 bg-[#0B1120] border border-[#1E293B] rounded-xl p-5 sm:p-6">
                    {PROHIBITED_ITEMS.map((item, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-3.5 text-[15.5px] leading-[1.65] text-[#E2E8F0]"
                      >
                        <span
                          aria-hidden="true"
                          className="mt-2.5 w-1.5 h-1.5 rounded-full bg-[#38BDF8] shrink-0"
                        />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-[#F8FAFC] font-medium">
                    Accounts involved in these activities may be suspended or
                    permanently terminated.
                  </p>
                </div>
              </section>

              {/* Section 3 */}
              <section
                id="reporting"
                className="scroll-mt-24 py-10 sm:py-12"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    03
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    3. Reporting Child Safety Concerns
                  </h2>
                </div>
                <div className="space-y-4 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>
                    Users can report inappropriate content, posts, accounts, and
                    child safety concerns directly through the reporting
                    features available within the Feathered application.
                  </p>
                  <p>
                    We encourage users to report suspected child exploitation
                    immediately.
                  </p>
                  <p>
                    Reports are reviewed for appropriate action, which may
                    include content removal, account suspension, permanent
                    account termination, and escalation to relevant authorities
                    where legally required.
                  </p>
                </div>
              </section>

              {/* Section 4 */}
              <section
                id="moderation"
                className="scroll-mt-24 py-10 sm:py-12"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    04
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    4. Moderation and Enforcement
                  </h2>
                </div>
                <div className="space-y-4 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>
                    Feathered is committed to addressing reports of child
                    exploitation and abuse.
                  </p>
                  <p>
                    We take appropriate action against accounts and content that
                    violate our child safety standards.
                  </p>
                  <p>
                    We may preserve relevant information and cooperate with
                    authorized law enforcement agencies and child protection
                    organizations in accordance with applicable laws.
                  </p>
                </div>
              </section>

              {/* Section 5 */}
              <section
                id="cooperation"
                className="scroll-mt-24 py-10 sm:py-12"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    05
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    5. Cooperation With Authorities
                  </h2>
                </div>
                <div className="space-y-4 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>
                    Feathered complies with applicable child safety laws and
                    regulations.
                  </p>
                  <p>
                    Where required by law, we will report suspected child sexual
                    abuse and exploitation to the appropriate regional and
                    national authorities and cooperate with relevant
                    investigations.
                  </p>
                </div>
              </section>

              {/* Section 6 */}
              <section
                id="contact"
                className="scroll-mt-24 py-10 sm:py-12"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    06
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    6. Child Safety Contact
                  </h2>
                </div>
                <div className="space-y-5 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>
                    We have designated a contact person responsible for
                    receiving child safety concerns and addressing questions
                    regarding our child safety practices and compliance.
                  </p>

                  <div className="bg-[#0B1120] border border-[#1E293B] rounded-xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[#64748B]">
                        Email
                      </div>
                      <a
                        href={`mailto:${CONTACT_EMAIL}`}
                        className="text-[18px] font-semibold text-[#F8FAFC] hover:text-[#38BDF8] transition-colors break-all"
                      >
                        {CONTACT_EMAIL}
                      </a>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0 print:hidden">
                      <button
                        type="button"
                        onClick={handleCopyEmail}
                        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#CBD5E1] hover:text-white bg-[#0F172A] hover:bg-[#162137] border border-[#1E293B] px-3.5 py-2 rounded-lg transition-colors"
                      >
                        {copiedEmail ? (
                          <>
                            <Check className="w-4 h-4 text-[#34D399]" />
                            <span className="text-[#34D399]">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4 text-[#94A3B8]" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <a
                        href={`mailto:${CONTACT_EMAIL}`}
                        className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] px-4 py-2 rounded-lg transition-colors"
                      >
                        <Mail className="w-4 h-4" />
                        <span>Send Email</span>
                      </a>
                    </div>
                  </div>

                  <p>
                    Users, parents, guardians, and relevant authorities can
                    contact us regarding suspected child exploitation, abuse, or
                    other child safety concerns.
                  </p>
                </div>
              </section>

              {/* Section 7 */}
              <section
                id="enforcement"
                className="scroll-mt-24 pt-10 sm:pt-12 pb-6"
              >
                <div className="flex items-baseline gap-3 mb-4">
                  <span className="font-mono text-[13px] font-semibold text-[#38BDF8]">
                    07
                  </span>
                  <h2 className="text-[22px] sm:text-[24px] font-bold tracking-tight text-[#F8FAFC]">
                    7. Policy Enforcement
                  </h2>
                </div>
                <div className="space-y-4 text-[16px] leading-[1.75] text-[#CBD5E1]">
                  <p>
                    Feathered reserves the right to remove prohibited material,
                    restrict accounts, suspend users, and permanently terminate
                    accounts involved in child sexual abuse or exploitation.
                  </p>
                  <p>
                    We continuously work to improve our safety practices and
                    protect users from exploitation and abuse.
                  </p>
                </div>
              </section>
            </div>

            {/* Official Platform Compliance Summary */}
            <footer className="mt-10 pt-8 border-t border-[#1E293B]">
              <div className="bg-[#0B1120] border border-[#1E293B] rounded-2xl p-6 sm:p-8">
                <dl className="grid grid-cols-1 sm:grid-cols-3 gap-6 text-[14px]">
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#64748B] mb-1.5">
                      Platform
                    </dt>
                    <dd className="text-[#F8FAFC] font-semibold">
                      Feathered – Social Network
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#64748B] mb-1.5">
                      Website
                    </dt>
                    <dd>
                      <a
                        href={PLATFORM_WEBSITE}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#38BDF8] hover:text-[#7DD3FC] font-medium transition-colors break-all"
                      >
                        <span>{PLATFORM_WEBSITE}</span>
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </a>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#64748B] mb-1.5">
                      Child Safety Contact
                    </dt>
                    <dd>
                      <a
                        href={`mailto:${CONTACT_EMAIL}`}
                        className="text-[#38BDF8] hover:text-[#7DD3FC] font-medium transition-colors break-all"
                      >
                        {CONTACT_EMAIL}
                      </a>
                    </dd>
                  </div>
                </dl>

                <div className="mt-6 pt-6 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-4 text-[13px] text-[#64748B] print:hidden">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <button
                      type="button"
                      onClick={() => navigate('/privacy')}
                      className="text-[#94A3B8] hover:text-[#F8FAFC] transition-colors"
                    >
                      Privacy Policy
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate('/terms')}
                      className="text-[#94A3B8] hover:text-[#F8FAFC] transition-colors"
                    >
                      Terms of Service
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate('/help')}
                      className="text-[#94A3B8] hover:text-[#F8FAFC] transition-colors"
                    >
                      Help &amp; Support
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleGoHome}
                    className="inline-flex items-center gap-1.5 font-semibold text-[#F8FAFC] hover:text-[#38BDF8] transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Return to Feathered</span>
                  </button>
                </div>
              </div>
            </footer>
          </article>
        </div>
      </main>
    </div>
  );
};

export default ChildSafetyPage;
