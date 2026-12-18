/*
 * "Klávesové zkratky": every keyboard shortcut of the web app (?, the palette, Settings).
 */
import { Fragment } from 'react';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { SHORTCUTS } from './shortcuts';
import { ShortcutKeys } from './ShortcutKeys';

interface Row {
  keys: string[];
  text: string;
}

function sections(): { title: string; rows: Row[] }[] {
  return [
    {
      title: t('web_palette_shortcuts_section_general'),
      rows: [
        { keys: [SHORTCUTS.palette], text: t('web_palette_shortcuts_palette') },
        { keys: [SHORTCUTS.search], text: t('web_palette_shortcuts_search') },
        { keys: [SHORTCUTS.newTransaction], text: t('web_palette_shortcuts_new') },
        { keys: [SHORTCUTS.help], text: t('web_palette_shortcuts_help') },
        { keys: [SHORTCUTS.chat], text: t('web_palette_shortcuts_chat') },
      ],
    },
    {
      title: t('web_palette_shortcuts_section_navigation'),
      rows: [
        { keys: [SHORTCUTS.goDashboard], text: t('web_palette_shortcuts_go', t('shell_nav_dashboard')) },
        { keys: [SHORTCUTS.goTransactions], text: t('web_palette_shortcuts_go', t('common_transactions')) },
        { keys: [SHORTCUTS.goAccounts], text: t('web_palette_shortcuts_go', t('common_accounts')) },
        { keys: [SHORTCUTS.goBudgets], text: t('web_palette_shortcuts_go', t('common_budgets')) },
      ],
    },
    {
      title: t('web_palette_shortcuts_section_editing'),
      rows: [
        { keys: [SHORTCUTS.save], text: t('web_palette_shortcuts_save') },
        { keys: [SHORTCUTS.close], text: t('web_palette_shortcuts_close') },
        { keys: ['up', 'down'], text: t('web_palette_shortcuts_rows') },
        { keys: ['enter'], text: t('web_palette_shortcuts_open_row') },
      ],
    },
    {
      title: t('web_palette_shortcuts_section_palette'),
      rows: [
        { keys: ['up', 'down'], text: t('web_palette_shortcuts_palette_move') },
        { keys: ['enter'], text: t('web_palette_shortcuts_palette_open') },
        { keys: ['tab', 'shift+tab'], text: t('web_palette_shortcuts_palette_groups') },
        { keys: ['escape', SHORTCUTS.palette], text: t('web_palette_shortcuts_palette_close') },
      ],
    },
  ];
}

export function ShortcutsHelpDialog({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Dialog
      title={t('web_palette_shortcuts')}
      icon="Keyboard"
      onDismiss={onDismiss}
      form
      actions={
        <Button variant="text" onClick={onDismiss}>
          {t('common_close')}
        </Button>
      }
    >
      <div className="pal-help">
        {sections().map((section) => (
          <section key={section.title}>
            <h3 className="title-small pal-help-title">{section.title}</h3>
            <dl className="pal-help-list">
              {section.rows.map((row) => (
                <div key={row.text} className="pal-help-row">
                  <dt>
                    {row.keys.map((spec, i) => (
                      <Fragment key={spec}>
                        {i > 0 ? <span className="pal-keys-then">{row.keys.length === 2 && spec === 'down' ? '' : t('web_palette_shortcuts_or')}</span> : null}
                        <ShortcutKeys spec={spec} />
                      </Fragment>
                    ))}
                  </dt>
                  <dd>{row.text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="body-small on-surface-variant" style={{ margin: 0 }}>
          {t('web_palette_shortcuts_note')}
        </p>
      </div>
    </Dialog>
  );
}
