/*
 * "Šablony": the transaction templates of the current data source (Android: ui/templates/TemplatesScreen.kt). A click
 * opens a new transaction filled from the template; the menu renames or deletes it. Templates are made in the
 * transaction detail ("Uložit jako šablonu"). Pinning to the home screen is Android only.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { paths } from '@/app/paths';
import { useSettings } from '@/data/settings';
import { t } from '@/i18n/i18n';
import { Screen } from '@/ui/components/Screen';
import { EmptyState } from '@/ui/components/States';
import { ConfirmDialog, OverflowMenu } from '@/ui/components/Dialogs';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { TemplateListRow, TemplateNameDialog } from './TemplateItems';
import { dataSourceKey, deleteTemplate, renameTemplate, useTemplates, type TransactionTemplate } from './templateStore';

export default function TemplatesScreen() {
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const settings = useSettings();
  const sourceKey = dataSourceKey(settings);
  const templates = useTemplates(sourceKey);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  /** Runs a write; a failure (blocked storage) shows its message instead of crashing. */
  const write = (block: () => void) => {
    try {
      block();
    } catch (e) {
      snackbar.show(errorMessage(e));
    }
  };

  const use = (template: TransactionTemplate) => navigate(paths.newTransaction({ type: template.type, templateId: template.id }));
  const renamingTemplate = templates.find((x) => x.id === renaming) ?? null;
  const deletingTemplate = templates.find((x) => x.id === deleting) ?? null;

  return (
    <Screen title={t('templates_title')} onBack={() => navigate(-1)}>
      {templates.length === 0 ? (
        <EmptyState icon="Bookmarks" title={t('templates_empty_title')} message={<span style={{ whiteSpace: 'pre-line' }}>{`${t('templates_empty_text')}\n\n${t('templates_local_note')}`}</span>} />
      ) : (
        <>
          <div className="stack">
            {templates.map((template) => (
              <TemplateListRow
                key={template.id}
                template={template}
                onClick={() => use(template)}
                trailing={
                  <OverflowMenu
                    label={t('web_templates_row_menu', template.name)}
                    items={[
                      { label: t('templates_rename'), icon: 'DriveFileRenameOutline', onClick: () => setRenaming(template.id) },
                      { label: t('common_delete'), icon: 'DeleteOutline', danger: true, onClick: () => setDeleting(template.id) },
                    ]}
                  />
                }
              />
            ))}
          </div>
          <p className="body-small on-surface-variant" style={{ padding: '16px 16px 0', margin: 0 }}>
            {t('templates_local_note')}
          </p>
        </>
      )}

      {renamingTemplate ? (
        <TemplateNameDialog
          title={t('templates_rename_title')}
          initial={renamingTemplate.name}
          onConfirm={(name) => {
            setRenaming(null);
            write(() => renameTemplate(renamingTemplate.id, name, sourceKey));
          }}
          onDismiss={() => setRenaming(null)}
        />
      ) : null}
      {deletingTemplate ? (
        <ConfirmDialog
          title={t('templates_delete_title')}
          text={t('templates_delete_text', deletingTemplate.name)}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setDeleting(null);
            write(() => deleteTemplate(deletingTemplate.id, sourceKey));
          }}
          onDismiss={() => setDeleting(null)}
        />
      ) : null}
    </Screen>
  );
}
