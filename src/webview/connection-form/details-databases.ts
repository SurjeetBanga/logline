import { applyUrl, draftUrl, suggestsIam, withoutPassword } from '../../core/connections/connection-form';
import { mongoUrl } from '../../core/connections/connections';
import { h, type Child } from './dom';
import type { FormContext } from './context';
/** How to connect to a database: a server by URL or fields, MongoDB, or a SQLite file. */
export function createDatabases(ctx: FormContext) {
  const { api, s, act } = ctx;
  const { field, secretField, profileField, choice, changed, renderDetails } = act;
  const { details } = ctx.el;
  function serverDetails(): Child[] {
    const name = s.draft.type === 'mysql' ? 'MySQL' : 'Postgres';
    const example =
      s.draft.type === 'mysql' ? 'mysql://user@db.example.com:3306/app' : 'postgres://user@db.example.com:5432/app';
    const urlPreview = h('code', { className: 'url-preview' }, draftUrl(s.draft) || '—');
    const iamHint = h(
      'div',
      { className: 'hint callout', hidden: !(suggestsIam(s.draft) && s.draft.auth === 'password') },
      'This is an Amazon RDS or Aurora host: it can sign in with an AWS IAM token instead of a password.',
    );
    const refresh = () => {
      urlPreview.textContent = draftUrl(s.draft) || '—';
      iamHint.hidden = !(suggestsIam(s.draft) && s.draft.auth === 'password');
    };
    const urlError = h('div', { className: 'error', id: 'error-url-entry', hidden: true });
    const urlInput = h('input', {
      id: 'field-url-entry',
      type: 'text',
      value: s.urlText || draftUrl(s.draft),
      placeholder: example,
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-describedby': 'error-url-entry',
      oninput: () => {
        s.urlText = urlInput.value;
        const next = applyUrl(s.draft, urlInput.value);
        s.urlInvalid = !next;
        urlError.hidden = !!next || !urlInput.value.trim();
        urlError.textContent = next ? '' : `Enter a URL such as ${example}`;
        if (next) {
          const movedPassword = withoutPassword(urlInput.value) !== urlInput.value;
          s.draft = next;
          // A password pasted with the URL moves to its own field and out of the URL.
          if (movedPassword) {
            const password = details.querySelector<HTMLInputElement>('#field-password');
            if (password) password.value = s.draft.password;
            urlInput.value = s.urlText = withoutPassword(urlInput.value);
          }
        }
        refresh();
        changed();
      },
      onkeydown: (event: KeyboardEvent) => {
        if (event.key === 'Enter') act.runTest();
      },
    });
    const connection =
      s.entry === 'url'
        ? h(
            'div',
            { className: 'field wide' },
            h('label', { for: 'field-url-entry' }, `${name} URL`),
            urlInput,
            h('div', { className: 'hint' }, 'A password in the URL moves to the password field below.'),
            urlError,
          )
        : h(
            'div',
            { className: 'grid server' },
            field('host', 'Host', { placeholder: 'db.example.com', onInput: (value) => set('host', value) }),
            field('port', 'Port', { inputMode: 'numeric', onInput: (value) => set('port', value) }),
            field('database', 'Database', { onInput: (value) => set('database', value) }),
            field('user', 'User', { onInput: (value) => set('user', value) }),
            h(
              'label',
              { className: 'check wide' },
              h('input', {
                type: 'checkbox',
                checked: s.draft.ssl || s.draft.auth === 'iam',
                disabled: s.draft.auth === 'iam',
                onchange: (event: Event) => {
                  s.draft.ssl = (event.target as HTMLInputElement).checked;
                  refresh();
                  changed();
                },
              }),
              'Require TLS, checking the server’s certificate',
            ),
            h('div', { className: 'wide hint' }, 'URL: ', urlPreview),
          );
    function set(key: 'host' | 'port' | 'user' | 'database', value: string) {
      s.draft[key] = value;
      refresh();
    }
    const auth =
      s.draft.auth === 'iam'
        ? profileField(
            'AWS profile that signs the token',
            'A 15-minute token is made for each connection, so no password is stored. TLS is required.',
          )
        : secretField(
            'password',
            'Password',
            'Leave empty if the server needs none. Kept in VS Code secret storage, never in settings.',
          );
    return [
      choice(
        'entry',
        'Enter the server as',
        s.entry,
        [
          { value: 'url', label: 'URL' },
          { value: 'fields', label: 'Fields' },
        ],
        (value) => {
          s.entry = value;
          s.urlText = '';
          s.urlInvalid = false;
          renderDetails();
        },
      ),
      connection,
      iamHint,
      choice(
        'auth',
        'Sign in with',
        s.draft.auth,
        [
          { value: 'password', label: 'Password' },
          { value: 'iam', label: 'AWS IAM token', hint: 'For Amazon RDS and Aurora' },
        ],
        (value) => {
          s.draft.auth = value;
          renderDetails();
          changed();
        },
      ),
      auth,
    ];
  }

  function mongoDetails(): Child[] {
    const password = secretField('password', 'Password');
    // A database of its own is asked for only when the URL does not end with one, or one was saved apart from it.
    const database = field('database', 'Database', {
      hint: 'The database the logs are in. The URL does not name one, or only names where to sign in.',
    });
    const refresh = () => {
      password.hidden = !mongoUrl(s.draft.url)?.user;
      database.hidden = !!mongoUrl(s.draft.url)?.database && !s.draft.database.trim();
    };
    refresh();
    return [
      field('url', 'MongoDB URL', {
        placeholder: 'mongodb+srv://reader@cluster0.example.net/app',
        wide: true,
        hint: 'A password in the URL moves to the password field, so the saved URL never holds one.',
        onInput: (value) => {
          const next = applyUrl(s.draft, value);
          if (next) {
            const movedPassword = withoutPassword(value) !== value;
            s.draft = next;
            const input = details.querySelector<HTMLInputElement>('#field-url');
            // Show the URL without the password the moment it moves out.
            if (input && movedPassword) input.value = s.draft.url;
            const passwordInput = details.querySelector<HTMLInputElement>('#field-password');
            if (passwordInput && movedPassword) passwordInput.value = s.draft.password;
          } else s.draft.url = value;
          refresh();
        },
      }),
      database,
      password,
    ];
  }

  function sqliteDetails(): Child[] {
    return [
      h(
        'div',
        { className: 'field wide' },
        h('label', { for: 'field-path' }, 'Database file'),
        h(
          'div',
          { className: 'inline' },
          h('input', {
            id: 'field-path',
            type: 'text',
            value: s.draft.path,
            placeholder: 'logs/app.db',
            spellcheck: 'false',
            'aria-describedby': 'error-path',
            oninput: (event: Event) => {
              s.draft.path = (event.target as HTMLInputElement).value;
              s.outsideWorkspace = false;
              changed('path');
            },
            onkeydown: (event: KeyboardEvent) => {
              if (event.key === 'Enter') act.runTest();
            },
          }),
          h(
            'button',
            { type: 'button', className: 'secondary', onclick: () => api.postMessage({ type: 'browse' }) },
            'Browse…',
          ),
        ),
        h(
          'div',
          { className: 'hint' },
          s.outsideWorkspace
            ? 'This file is outside the workspace, so its full path is saved and the setting only works on this machine.'
            : 'A file inside the workspace is saved relative to it, so the setting works on every clone. It is opened read-only.',
        ),
        h('div', { className: 'error', id: 'error-path', 'data-error-for': 'path', hidden: true }),
      ),
    ];
  }

  return { serverDetails, mongoDetails, sqliteDetails };
}
