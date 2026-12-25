import { Group, SimpleGrid, Stack } from '@mantine/core';
import { ATTACHMENT_CATEGORIES } from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { BodyText, Button, FileField, Notice, Panel, SelectField, TextField } from '../components';
import { ACCEPT, openFile, uploadFile } from './upload';

// Documents of a record (M2-5): manuals, drawings, certificates and photos, each labelled with
// its scan state ("Not scanned yet" until M5). Uploading sends the file straight to the file
// host, then attaches it. Removing hides a document; nothing is deleted. Used on the Model page
// and the Machine page (M2-6).

interface Doc {
  id: string;
  file_id: string;
  category: string;
  title: string;
  version: number;
  filename: string;
  content_type: string;
  size: number;
  scanLabel: string;
}

const CATEGORY_LABEL: Record<(typeof ATTACHMENT_CATEGORIES)[number], string> = {
  manual: 'Manual',
  drawing: 'Drawing',
  certificate: 'Certificate',
  photo: 'Photo',
  invoice_copy: 'Invoice copy',
  other: 'Other',
};

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

type Message = { tone: 'success' | 'error'; text: string } | undefined;

export function DocumentsPanel({
  ownerPath,
  canManage,
  attachmentPath = (id) => `/attachments/${id}`,
}: {
  ownerPath: string;
  canManage: boolean;
  /** Where one document is changed or removed; model documents use /attachments/{id}. */
  attachmentPath?: (id: string) => string;
}) {
  const [docs, setDocs] = useState<Doc[] | undefined>();
  const [file, setFile] = useState<File | undefined>();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<(typeof ATTACHMENT_CATEGORIES)[number]>('manual');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState<string | undefined>();
  const [formKey, setFormKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setDocs(await api<Doc[]>('GET', `${ownerPath}/attachments`));
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, [ownerPath]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    const found = {
      ...(file === undefined && { file: 'Choose a file' }),
      ...(title.trim() === '' && { title: 'Give it a title, such as Operator manual' }),
    };
    setErrors(found);
    setMessage(undefined);
    if (file === undefined || Object.keys(found).length > 0) return;
    setBusy('upload');
    try {
      const fileId = await uploadFile(file);
      await api('POST', `${ownerPath}/attachments`, {
        id: crypto.randomUUID(),
        fileId,
        category,
        title: title.trim(),
      });
      setFile(undefined);
      setTitle('');
      setFormKey((k) => k + 1);
      await load();
      setMessage({ tone: 'success', text: `${title.trim()} added.` });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function open(doc: Doc) {
    setBusy(doc.id);
    setMessage(undefined);
    try {
      await openFile(doc.file_id);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function remove(doc: Doc) {
    setBusy(`remove-${doc.id}`);
    setMessage(undefined);
    try {
      await api('PATCH', attachmentPath(doc.id), { version: doc.version, removed: true });
      await load();
      setMessage({ tone: 'success', text: `${doc.title} removed.` });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Panel
      title="Documents"
      description="Manuals, drawings and certificates. Files are not scanned for viruses until a later release."
    >
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      {docs?.length === 0 && <BodyText dimmed>No documents yet.</BodyText>}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {docs?.map((d) => (
          <Group
            key={d.id}
            component="li"
            justify="space-between"
            wrap="wrap"
            gap="xs"
            data-document={d.title}
          >
            <Stack gap={0}>
              <BodyText>{d.title}</BodyText>
              <BodyText dimmed size="sm">
                {`${CATEGORY_LABEL[d.category as keyof typeof CATEGORY_LABEL] ?? d.category} · ${d.filename} · ${sizeText(d.size)} · ${d.scanLabel}`}
              </BodyText>
            </Stack>
            <Group gap="xs">
              <Button variant="secondary" loading={busy === d.id} onClick={() => void open(d)}>
                Download
              </Button>
              {canManage && (
                <Button
                  variant="secondary"
                  loading={busy === `remove-${d.id}`}
                  onClick={() => void remove(d)}
                >
                  Remove
                </Button>
              )}
            </Group>
          </Group>
        ))}
      </Stack>
      {canManage && (
        <form
          key={formKey}
          onSubmit={(event) => void add(event)}
          noValidate
          aria-label="Add document"
        >
          <Stack gap="xs">
            <FileField
              label="File"
              name="document"
              accept={ACCEPT}
              description="PDF, JPEG, PNG or WebP"
              onChange={setFile}
              {...(errors['file'] !== undefined && { error: errors['file'] })}
            />
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextField
                label="Title"
                name="documentTitle"
                value={title}
                onChange={setTitle}
                {...(errors['title'] !== undefined && { error: errors['title'] })}
              />
              <SelectField
                label="Kind"
                name="documentCategory"
                value={category}
                onChange={(v) => setCategory(v as typeof category)}
                options={ATTACHMENT_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))}
              />
            </SimpleGrid>
            <Group justify="flex-end">
              <Button type="submit" loading={busy === 'upload'}>
                Add document
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Panel>
  );
}
