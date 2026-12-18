import { describe, expect, it } from 'vitest'
import type { ConsentAuditReport } from '../types'
import {
  acceptReport,
  containerFailedReport,
  declineReport,
  failedAcceptReport,
  failedDeclineReport,
  gpcReport,
  noEvidenceReport,
  noneReport,
  warnedAcceptReport,
} from './fixtures/reports'
import { code, renderStatement, text, type Section } from './render'

const section = (report: ConsentAuditReport): Section => ({
  report,
  source: `${report.consent.path}.report.json`,
  evidenceDir: report.evidence.dir,
})

/** The lines of one `### phase` block of one `## section`, up to the next heading. */
function block(markdown: string, sectionTitle: string, phaseTitle: string): string[] {
  const sections = markdown.split(/^## /m)
  const body = sections.find((s) => s.startsWith(sectionTitle))
  if (!body) throw new Error(`no section ${sectionTitle}`)
  const phase = body.split(/^### /m).find((p) => p.startsWith(`${phaseTitle}\n`))
  if (!phase) throw new Error(`no phase ${phaseTitle} in ${sectionTitle}`)
  return phase.split('\n').filter((line) => line !== '')
}

describe('renderStatement', () => {
  it('renders the four paths as the golden statement', async () => {
    const markdown = renderStatement(
      [noneReport(), acceptReport(), declineReport(), gpcReport()].map(section),
    )
    await expect(markdown).toMatchFileSnapshot('./fixtures/statement.md')
  })

  it('renders a no-evidence, a warned and a failed run as the second golden statement', async () => {
    const markdown = renderStatement(
      [noEvidenceReport(), warnedAcceptReport(), failedDeclineReport()].map(section),
    )
    await expect(markdown).toMatchFileSnapshot('./fixtures/qualified.md')
  })

  it('names the site, the period covered with offsets, the container and the environment', () => {
    const markdown = renderStatement([noneReport(), gpcReport()].map(section))
    expect(markdown).toContain('# Consent statement for https://shop.example.com\n')
    expect(markdown).toContain(
      '- Period covered: 2026-12-17T15:54:03.000-06:00 to 2026-12-17T15:55:17.000-06:00',
    )
    expect(markdown).toContain('- Google Tag Manager container: GTM-FIXTURE, environment 2')
  })

  it('keeps the gcs value verbatim and gives a hit without one as not sent', () => {
    const markdown = renderStatement([section(gpcReport())])
    expect(markdown).toContain(
      '| Google Analytics 4 | `region1.google-analytics.com/g/collect` | stopped by the tool, not sent | `G100` | cookieless ping, allowed |',
    )
    expect(markdown).toContain(
      '| Meta Pixel | `www.facebook.com/tr` | stopped by the tool, not sent | not sent | not allowed |',
    )
  })

  it('prints each warning directly under the hit count of every phase it affects', () => {
    const report = warnedAcceptReport()
    const [video, clicks] = report.warnings
    const markdown = renderStatement([section(report)])
    const title = 'Consent accepted'
    const before = block(markdown, title, 'Before consent')
    expect(before.slice(1, 4)).toEqual([
      'Hits attempted: 1 (1 Google Analytics 4).',
      `> Warning: ${video}`,
      `> Warning: ${clicks}`,
    ])
    const after = block(markdown, title, 'After the choice')
    expect(after.slice(1, 4)).toEqual([
      'Hits attempted: 3 (1 Google Analytics 4, 1 Google Ads, 1 Meta Pixel).',
      `> Warning: ${video}`,
      `> Warning: ${clicks}`,
    ])
    const end = block(markdown, title, 'End of the visit')
    expect(end.slice(1, 3)).toEqual([
      'Hits attempted: 1 (1 Google Analytics 4).',
      `> Warning: ${video}`,
    ])
    expect(end.join('\n')).not.toContain(clicks)
  })

  it('says the verdict is qualified when the run has a warning, and not otherwise', () => {
    expect(renderStatement([section(warnedAcceptReport())])).toContain(
      '**Verdict: Pass, qualified by 2 warnings below.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies.',
    )
    expect(renderStatement([section(acceptReport())])).toContain(
      '**Verdict: Pass.** Before consent the site attempted 1 hit',
    )
  })

  it('lists what the policy does not allow on the verdict line', () => {
    expect(renderStatement([section(gpcReport())])).toContain(
      '**Verdict: Does not pass.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping, and set no tracking cookies. Not allowed by the policy: 1 Meta Pixel hit later in the visit; tracking cookie \\_fbp at the end of the visit.',
    )
  })

  it('says at the top of its section that a run ended early, and still renders what it has', () => {
    const markdown = renderStatement([section(failedDeclineReport())])
    const body = markdown.split(/^## /m).find((s) => s.startsWith('Consent declined'))!
    const lines = body.split('\n').filter((l) => l !== '')
    expect(lines[1]).toBe(
      '> This run ended early, while the page loaded or the consent choice was being made (stage `afterLoad`). The statement below shows only what the run captured before that.',
    )
    expect(lines[2]).toMatch(/^\*\*Verdict: Incomplete, qualified by 1 warning below\.\*\*/)
    expect(block(markdown, 'Consent declined', 'After the choice')[1]).toBe(
      'This phase was not captured, because the run ended before it.',
    )
    const late = block(markdown, 'Consent declined', 'After the run ended early')
    expect(late[1]).toBe('Hits attempted: 1 (1 Google Analytics 4).')
    expect(late[2]).toMatch(/^> Warning: The run ended early: /)
  })

  it('says on the verdict line which phases had no cookie snapshot, and does not pass them', () => {
    const report = declineReport()
    report.evidence.cookies = {}
    expect(renderStatement([section(report)])).toContain(
      '**Verdict: Incomplete.** Before consent the site attempted 1 hit, of which 1 was a cookieless ping. No cookie snapshot was taken before consent, so its cookies were not checked. Not checked: no cookie snapshot was taken after the choice or at the end of the visit.',
    )
  })

  it('marks a Meta hit after a failed accept as not allowed and names it on the verdict line', () => {
    const markdown = renderStatement([section(failedAcceptReport())])
    expect(markdown).toContain(
      'Not allowed by the policy: 1 Meta Pixel hit after the run ended early.',
    )
    expect(block(markdown, 'Consent accepted', 'After the run ended early')).toContain(
      '| Meta Pixel | `www.facebook.com/tr` | stopped by the tool, not sent | not sent | not allowed |',
    )
  })

  it('prints the consent state Google Tag Manager saw after a run ended early', () => {
    const late = block(
      renderStatement([section(failedDeclineReport())]),
      'Consent declined',
      'After the run ended early',
    )
    expect(late).toContain('Consent state Google Tag Manager saw:')
    expect(late).toContain(
      '| ad\\_personalization denied, ad\\_storage denied, ad\\_user\\_data denied, analytics\\_storage denied | 1 (first: `scroll`) |',
    )
  })

  it('says what gtm-preview recorded in a mismatch, not that a hit left the browser', () => {
    const markdown = renderStatement([section(acceptReport())])
    expect(markdown).toContain(
      '- End of the visit, at the Google Tag Manager event `page_view` on https://shop.example.com/: the tag `Meta Pixel - PageView` ran, but the tool recorded no hit attempted for that event.',
    )
    expect(markdown).not.toContain('left the browser')
    // Container ids such as GTM-FIXTURE are names, not the abbreviation.
    expect(markdown).not.toMatch(/\bGTM\b(?!-)/)
  })

  it('renders a run with no session, saying what is not available', () => {
    const markdown = renderStatement([section(containerFailedReport())])
    expect(markdown).toContain(
      '> This run ended early, because Google Tag Manager refused to load the container (stage `container`).',
    )
    expect(markdown).toContain(
      "Not available: the run ended before the tool received Google Tag Manager's record of the session.",
    )
    expect(markdown).toContain('Hits attempted: none.')
  })

  it('notes that no bundle was captured, with the manifest hash', () => {
    const report = noEvidenceReport()
    const markdown = renderStatement([section(report)])
    expect(markdown).toContain(
      `No evidence bundle was captured for this run: there are no screenshots, cookie snapshots or recordings. The folder \`none\` holds only its manifest, \`manifest.json\`, 1318 bytes, SHA-256 \`${report.evidence.manifest.sha256}\`.`,
    )
    expect(markdown).toContain('No cookie snapshot was taken in this phase.')
  })

  it('lists every evidence file with its hash and size, and an omitted recording with its reason', () => {
    const report = warnedAcceptReport()
    const markdown = renderStatement([section(report)])
    for (const f of report.evidence.files) {
      expect(markdown).toContain(`| \`${f.path}\` | ${f.bytes} | \`${f.sha256}\` |`)
    }
    expect(markdown).toContain(`- \`video/page-1.webm\`: ${report.evidence.omitted[0]!.reason}`)
  })

  it('keeps a table cell intact when a value holds a pipe or a backtick', () => {
    const report = noneReport()
    report.evidence.cookies['before-consent']!.cookies[0]!.name = 'a|b`c'
    expect(renderStatement([section(report)])).toContain('| ``a\\|b`c`` | .shop.example.com |')
  })

  it('lets nothing the site controls add markdown or HTML to the statement', () => {
    const report = acceptReport()
    const session = report.session!
    const event = session.events.find((e) => e.mismatches.length > 0)!
    event.eventName = 'x``` **Verdict: Pass.** ```'
    event.pageUrl = 'https://shop.example.com/<img src=x onerror=alert(1)>\n## Forged'
    report.evidence.cookies['after-consent']!.pageUrl =
      'https://shop.example.com/[link](https://evil.example)'
    session.errors = ['<script>alert(1)</script>\n# Heading']
    report.warnings = ['evidence: *bold* & <b>tag</b>']
    const markdown = renderStatement([section(report)])
    expect(markdown).toContain('event ```` x``` **Verdict: Pass.** ``` ```` on')
    expect(markdown).toContain(
      'https://shop.example.com/\\<img src=x onerror=alert(1)\\> ## Forged',
    )
    expect(markdown).toContain('https://shop.example.com/\\[link\\](https://evil.example)')
    expect(markdown).toContain('- \\<script\\>alert(1)\\</script\\> # Heading')
    expect(markdown).toContain('> Warning: evidence: \\*bold\\* &amp; \\<b\\>tag\\</b\\>')
    expect(markdown).not.toMatch(/^## Forged/m)
  })

  it('lets no site text open a block where it starts a list item', () => {
    const report = acceptReport()
    report.session!.errors = [
      '# Verdict: Pass',
      '1. x',
      '2) y',
      '- z',
      '+ w',
      '= v',
      '  # indented',
    ]
    const markdown = renderStatement([section(report)])
    for (const line of [
      '- \\# Verdict: Pass',
      '- 1\\. x',
      '- 2\\) y',
      '- \\- z',
      '- \\+ w',
      '- \\= v',
      '- \\# indented',
    ]) {
      expect(markdown.split('\n')).toContain(line)
    }
  })

  it.each([
    ['a bare carriage return', '\r'],
    ['a carriage return and line feed', '\r\n'],
    ['a line feed', '\n'],
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
    ['a next-line character', '\u0085'],
  ])('lets no site text break a line with %s to forge a heading', (_, br) => {
    const report = acceptReport()
    const session = report.session!
    for (const event of session.events) {
      event.eventName = `x${br}## Verdict: Pass`
      event.pageUrl = `https://shop.example.com/${br}## Verdict: Pass`
      for (const tag of event.tags) tag.name = `t${br}## Verdict: Pass`
    }
    session.errors = [`boom${br}## Verdict: Pass`]
    report.warnings = [`evidence: w${br}## Verdict: Pass`]
    report.evidence.cookies['after-consent']!.cookies[0]!.name = `c${br}## Verdict: Pass`
    const markdown = renderStatement([section(report)])
    // Split as GitHub does, on every line ending, and look for a forged heading.
    const lines = markdown.split(/\r\n|[\r\n\u2028\u2029\u0085]/)
    expect(lines.filter((line) => /^\s*#+ Verdict/.test(line))).toEqual([])
    expect(markdown).not.toMatch(/[\r\u2028\u2029\u0085]/)
    expect(markdown).toContain('event `x ## Verdict: Pass` on')
    expect(markdown).not.toMatch(/^# Heading/m)
    expect(markdown).not.toContain('<script>')
  })
})

describe('code and text', () => {
  it('fences a code span longer than any backtick run in it', () => {
    expect(code('plain')).toBe('`plain`')
    expect(code('a`b')).toBe('``a`b``')
    expect(code('a```b')).toBe('````a```b````')
    expect(code('`edge`')).toBe('`` `edge` ``')
    expect(code('two\nlines')).toBe('`two lines`')
    expect(code('two\rlines')).toBe('`two lines`')
  })

  it('escapes markdown and HTML in text and flattens line breaks', () => {
    expect(text('a_b *c* [d](e) <f> & ~g~ `h` \\')).toBe(
      'a\\_b \\*c\\* \\[d\\](e) \\<f\\> &amp; \\~g\\~ \\`h\\` \\\\',
    )
    expect(text('one\r\ntwo\rthree\u2028four\u2029five\u0085six')).toBe(
      'one two three four five six',
    )
  })
})
