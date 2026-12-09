import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { KIND_TEXT, suggestedLive, type BlockChoices } from '../lib/blocks';
import { captureUrl, previewDocument, takeSnapshot, waitForPage, type FoundBlock, type Snapshot } from '../lib/capture';
import { saveStaticPage, type SitePage } from '../lib/api';
import styles from '../staticPages.module.css';

const kB = (value: number) => `${Math.max(1, Math.round(value / 1000))} kB`;
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

interface Props {
  page: SitePage;
  choices: BlockChoices;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Takes one page's snapshot: loads the page as a visitor sees it (shown small while it loads), lists its
 * blocks with the plugin's suggestion for each, shows the result in a preview that runs no script, and
 * saves it only when the owner says so. Changing a block's choice asks for a retake, because the
 * snapshot has to be read again with that block live (or not).
 */
export default function CaptureDialog({ page, choices: initialChoices, onClose, onSaved }: Props) {
  const titleId = useId();
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [choices, setChoices] = useState<BlockChoices>(initialChoices);
  const [usedChoices, setUsedChoices] = useState<BlockChoices>(initialChoices);
  const [step, setStep] = useState('Loading the page as a visitor sees it…');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const loading = !snapshot && !error;

  useEffect(() => {
    const element = frame.current;
    if (!element) return undefined;
    let active = true;
    setSnapshot(null);
    setError('');
    const taken = { ...choices };
    const previous = element.contentDocument;
    const run = async () => {
      try {
        const doc = await waitForPage(element, (text) => active && setStep(text), previous);
        if (!active) return;
        setStep('Reading the page…');
        const result = takeSnapshot(doc, taken);
        if (!active) return;
        setUsedChoices(taken);
        setSnapshot(result);
      } catch (captureError) {
        if (active) setError(errorText(captureError, 'The snapshot could not be taken.'));
      } finally {
        // The page has been read (or failed): stop it running in the background. Not for a run that was
        // replaced (a retake, or React's development double effect): the frame now belongs to the new one.
        if (active) element.src = 'about:blank';
      }
    };
    element.src = captureUrl(page.path);
    void run();
    return () => {
      active = false;
    };
    // `choices` is read once per attempt on purpose: a change asks for a retake rather than starting one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, page.path]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const dirty = useMemo(() => JSON.stringify(choices) !== JSON.stringify(usedChoices), [choices, usedChoices]);
  const preview = useMemo(() => (snapshot ? previewDocument(snapshot) : ''), [snapshot]);

  const toggle = (block: FoundBlock, live: boolean) => {
    setChoices((current) => {
      const next = { ...current };
      // Only a choice that differs from the suggestion is stored: a block left as suggested follows it.
      if (live === suggestedLive(block.kind)) delete next[block.key];
      else next[block.key] = live ? 'live' : 'static';
      return next;
    });
  };

  const save = async () => {
    if (!snapshot) return;
    setSaving(true);
    setError('');
    try {
      // Only choices for blocks still on the page are kept.
      const present = new Set(snapshot.blocks.map((block) => block.key));
      const kept = Object.fromEntries(Object.entries(usedChoices).filter(([key]) => present.has(key)));
      await saveStaticPage(page, snapshot, kept);
      onSaved();
    } catch (saveError) {
      setError(errorText(saveError, 'The snapshot was not saved.'));
      setSaving(false);
    }
  };

  const liveCount = snapshot?.blocks.filter((block) => block.live).length ?? 0;

  return (
    <div className={styles.backdrop} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId} className={styles.dialogTitle}>Snapshot of “{page.title}”</h2>
        <p className={styles.muted}><span className={styles.path}>{page.path}</span> — taken as a visitor who is not signed in sees it.</p>

        {error && <div className={styles.error} role="alert">{error}</div>}
        {dirty && snapshot && (
          <div className={styles.warning} role="status">
            You changed which blocks load live. Retake the snapshot to apply it before saving.
          </div>
        )}

        <div className={styles.dialogBody}>
          <section aria-label="Blocks on this page">
            {loading && <p role="status">{step}</p>}
            {snapshot && (
              <>
                <p className={styles.muted} style={{ marginBottom: 8 }}>
                  {snapshot.blocks.length
                    ? `${snapshot.blocks.length} blocks found, ${liveCount} loading live. Ticked blocks show a placeholder in the snapshot and load live when the page is ready.`
                    : 'No blocks were recognised on this page: the whole page is saved in the snapshot.'}
                </p>
                {snapshot.blocks.length > 0 && (
                  <ul className={styles.blockList}>
                    {snapshot.blocks.map((block) => {
                      const locked = block.kind === 'personal';
                      const checked = locked || (choices[block.key] ? choices[block.key] === 'live' : suggestedLive(block.kind));
                      const inputId = `${titleId}-${block.key}`;
                      return (
                        <li key={block.key} className={styles.blockRow}>
                          <input
                            id={inputId}
                            type="checkbox"
                            checked={checked}
                            disabled={locked || saving}
                            onChange={(event) => toggle(block, event.target.checked)}
                            aria-describedby={`${inputId}-kind`}
                          />
                          <label htmlFor={inputId}>
                            <span className={styles.blockName}>Load live: {block.label}</span>
                            {block.sample && <span className={styles.blockSample} style={{ display: 'block' }}>{block.sample}</span>}
                          </label>
                          <span id={`${inputId}-kind`} className={styles.blockKind} title={KIND_TEXT[block.kind].hint}>
                            {KIND_TEXT[block.kind].label}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </section>

          <section aria-label={snapshot ? 'Preview of the snapshot' : 'The page being loaded'}>
            {/* While loading: the page itself, small. After: the snapshot alone, in a frame that runs no script. */}
            <div className={styles.frameBox} hidden={Boolean(snapshot)}>
              <iframe key={attempt} ref={frame} className={styles.frame} title="The page, loading as a visitor sees it" tabIndex={-1} />
            </div>
            {snapshot && (
              <div className={styles.frameBox}>
                <iframe className={styles.frame} title="Preview of the snapshot" sandbox="" srcDoc={preview} />
              </div>
            )}
            {snapshot && <p className={styles.muted}>The preview shows what a visitor sees before the page has loaded. Grey boxes are live blocks.</p>}
          </section>
        </div>

        <div className={styles.footer}>
          {snapshot && <span className={styles.size}>HTML {kB(snapshot.html.length)} · CSS {kB(snapshot.css.length)}</span>}
          <button type="button" className={styles.secondary} onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className={styles.secondary} onClick={() => setAttempt((value) => value + 1)} disabled={loading || saving}>
            Retake snapshot
          </button>
          <button type="button" className={styles.primary} onClick={() => void save()} disabled={!snapshot || dirty || saving}>
            {saving ? 'Saving…' : 'Save snapshot'}
          </button>
        </div>
      </div>
    </div>
  );
}
