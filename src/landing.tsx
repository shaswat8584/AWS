import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'

const pillars = [
  {
    title: 'Detached ECDSA Signatures',
    detail: 'Every PDF is hashed (SHA-256) and signed with an asymmetric P-256 key in AWS KMS—tampering with a single byte fails verification.',
  },
  {
    title: 'Template Studio & Bulk CSV',
    detail: 'Customize versioned HTML/CSS templates in Monaco, preview live, and issue single or batch (up to 20 rows) 1-page PDFs with QR codes.',
  },
  {
    title: 'Zero-Login Public Verifier',
    detail: 'Anyone can scan the QR code or upload the original PDF on /verify to check authenticity, issuer identity, and live revocation status.',
  },
] as const

export function Landing() {
  return <section aria-label="About Certify" className="mb-12 space-y-10 border-b border-[#d9ddd3] pb-12">
    <div className="grid gap-8 lg:grid-cols-[1.25fr_0.95fr] lg:items-center">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <Badge variant="success" label="Tamper-Evident PDFs" />
          <Badge variant="neutral" label="QR + File Integrity" />
        </div>
        <h1 className="display text-4xl text-[#102e26] sm:text-5xl lg:text-6xl">
          Issue verifiable certificates. Prove authenticity in seconds.
        </h1>
        <p className="max-w-xl text-base leading-relaxed text-[#3d6155] sm:text-lg">
          Certify lets approved organizations design print-ready PDF credentials, sign them with detached ECDSA signatures, and publish instant public verification links.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <a href="#workspace">
            <Button label="Issuer & Admin Sign-In" variant="primary" />
          </a>
          <a href="/verify"
            className="inline-flex items-center rounded-lg border border-[#b5c2bb] bg-[#fffefa] px-4 py-2.5 text-sm font-semibold text-[#143e33] transition-colors hover:bg-[#e7eee2]">
            Verify a certificate →
          </a>
        </div>
      </div>

      <div className="panel flex flex-col items-center justify-center gap-4 text-center">
        <img
          src="/certify-logo.jpg"
          alt="Certify logo"
          className="h-44 w-44 rounded-2xl border border-[#e4e6dc] bg-white object-contain p-2 shadow-xs sm:h-52 sm:w-52"
        />
        <div className="space-y-1">
          <p className="text-sm font-semibold text-[#102e26]">End-to-End Document Integrity</p>
          <p className="text-xs text-[#3d6155]">SHA-256 Digest · ECDSA P-256 · Live Revocation</p>
        </div>
      </div>
    </div>

    <div className="grid gap-4 md:grid-cols-3">
      {pillars.map(item => <article key={item.title} className="panel space-y-2 p-5">
        <h2 className="text-base font-semibold text-[#102e26]">{item.title}</h2>
        <p className="text-sm leading-relaxed text-[#3d6155]">{item.detail}</p>
      </article>)}
    </div>
  </section>
}
