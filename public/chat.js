// Group messenger + voice rooms. Voice is peer-to-peer WebRTC: the server only passes
// connection details between people in the same room.
(() => {
  const app = document.getElementById('chatApp');
  if (!app) return;
  let me = JSON.parse(app.dataset.me);
  const REACTIONS = me.reactions;
  const RULES = me.rules || [];
  const $ = id => document.getElementById(id);

  // ------------------------------------------------------------------ language
  const RU = {
    'connecting…': 'подключение…',
    'disconnected, reconnecting…': 'нет связи, переподключаюсь…',
    'Connection lost, you left the voice room.': 'Связь потеряна, вы вышли из голосовой комнаты.',
    'You are time-banned': 'Вы временно заблокированы',
    'Message (Enter to send, Shift+Enter for a new line)': 'Сообщение (Enter — отправить, Shift+Enter — новая строка)',
    'Muted by auto-moderation until {time}': 'Автомодерация запретила вам писать до {time}',
    'No groups': 'Нет групп',
    'You are not in any group yet. Join one of the open groups listed on the left.': 'Вы пока не состоите ни в одной группе. Вступите в одну из открытых групп из списка слева.',
    'Voice rooms are turned off on this site.': 'Голосовые комнаты на этом сайте выключены.',
    Chat: 'Чат',
    'loading…': 'загрузка…',
    'Could not load messages.': 'Не удалось загрузить сообщения.',
    '[load older messages]': '[загрузить более ранние]',
    'No messages yet. Say hi!': 'Сообщений пока нет. Поздоровайтесь!',
    '(edited)': '(изменено)',
    pinned: 'закреплено',
    React: 'Реакция',
    Edit: 'Изменить',
    Pin: 'Закрепить',
    Unpin: 'Открепить',
    Delete: 'Удалить',
    'Delete this message?': 'Удалить это сообщение?',
    'Enter to save, Esc to cancel': 'Enter — сохранить, Esc — отмена',
    '[save]': '[сохранить]',
    '[cancel]': '[отмена]',
    Pinned: 'Закреплено',
    '[unpin]': '[открепить]',
    'That message is further back in history. Load older messages to see it.': 'Это сообщение раньше в истории. Загрузите более ранние сообщения, чтобы его увидеть.',
    'Not connected yet. Try again in a moment.': 'Ещё нет связи. Попробуйте через секунду.',
    'Voice {n}': 'Голос {n}',
    '(empty)': '(пусто)',
    '[leave]': '[выйти]',
    '[join]': '[войти]',
    ' (you)': ' (вы)',
    'In voice: ': 'В голосе: ',
    'linked with {a} of {b}': 'связь с {a} из {b}',
    'waiting for others…': 'ждём остальных…',
    Unmute: 'Включить микрофон',
    Mute: 'Выключить микрофон',
    Leave: 'Выйти',
    'Voice needs a secure (https) connection and a browser with microphone support.': 'Для голоса нужно защищённое (https) соединение и браузер с микрофоном.',
    'No microphone access: {err}': 'Нет доступа к микрофону: {err}',
    Admin: 'Админ',
    'Senior admin': 'Старший админ',
    '— rule —': '— правило —',
    'What is wrong': 'Что не так',
    'Report this message to admins': 'Пожаловаться админам на это сообщение',
    'Send report': 'Отправить жалобу',
    Report: 'Пожаловаться',
    'Thank you. Admins will look at it.': 'Спасибо. Админы посмотрят.',
    'waiting for admin approval': 'ждёт одобрения админа',
    'Sent. Admins will check the file first: until then only you see it.': 'Отправлено. Сначала файл проверят админы: до этого его видите только вы.',
    'uploading {name}…': 'загрузка {name}…',
    'Upload failed.': 'Не удалось загрузить.',
    'Too big: the limit is {n} MB.': 'Слишком большой файл: лимит {n} МБ.',
    'Approved files from your groups. Click one to send it here.': 'Одобренные файлы из ваших групп. Нажмите, чтобы отправить сюда.',
    'No approved files yet.': 'Одобренных файлов пока нет.',
    'Pick a group first.': 'Сначала выберите группу.',
    'Mute in chat': 'Запретить писать',
    'Mute {name} in chat for…': 'Запретить {name} писать в чате на…',
    'reason (optional)': 'причина (необязательно)',
    '{n} min': '{n} мин',
    '{n} h': '{n} ч',
    '{n} d': '{n} дн',
    'Muted in chat until {time}': 'Вам запрещено писать в чате до {time}',
    'New messages': 'Новые сообщения',
    'Open groups you can join:': 'Открытые группы, в которые можно вступить:',
    'You are already in every open group.': 'Вы уже во всех открытых группах.',
    '{n} members': 'участников: {n}',
    '[join group]': '[вступить]',
    'Open group: anyone can join it.': 'Открытая группа: вступить может любой.',
    'Hidden group: root adds people to it.': 'Скрытая группа: людей в неё добавляет root.',
    "Admins' chat: every admin is here, members never see it.": 'Чат админов: здесь все админы, участники его не видят.',
    'Everyone who registers joins it automatically.': 'Все новые участники попадают сюда автоматически.',
    'Leave this group': 'Выйти из группы',
    'Leave the group "{name}"?': 'Выйти из группы «{name}»?',
    'Manage this group (members, name, who can see it)': 'Управлять группой (участники, название, кто её видит)',
    'Voice settings (push to talk, noise suppression, screen sharing) appear under the voice room once you join it.': 'Настройки голоса (говорить по кнопке, шумоподавление, показ экрана) появляются под голосовой комнатой, когда вы в неё входите.',
    'Members: {names}': 'Участники: {names}',
    'Listen without being seen or heard': 'Слушать, оставаясь невидимым и неслышимым',
    '[listen 👁]': '[слушать 👁]',
    'Let them talk': 'Разрешить говорить',
    'Mute for everyone': 'Заглушить для всех',
    Volume: 'Громкость',
    'invisible, listening': 'невидимо, только слушаете',
    'Open mic': 'Микрофон открыт',
    'Push to talk': 'Говорить по кнопке',
    'Hold to talk': 'Держите, чтобы говорить',
    'or hold the key': 'или держите клавишу',
    'Noise suppression': 'Шумоподавление',
    'Sends nothing while you are quiet, so keyboard and room noise stay out': 'Пока вы молчите, звук не передаётся: клавиатура и шум комнаты не слышны',
    'Noise gate': 'Шумовой порог',
    'Gate threshold': 'Порог срабатывания',
    'An admin muted you in this room.': 'Админ заглушил вас в этой комнате.',
    'Stop sharing': 'Остановить показ',
    'Share screen': 'Показать экран',
    'Press the key you want to hold for talking.': 'Нажмите клавишу, которую будете держать, чтобы говорить.',
    '{name} muted you in voice.': '{name} заглушил(а) вас в голосе.',
    '{name} let you talk again.': '{name} снова разрешил(а) вам говорить.',
    'This browser cannot share the screen.': 'Этот браузер не умеет показывать экран.',
    'Click: full screen': 'Клик — на весь экран',
    'Your screen': 'Ваш экран',
  };
  const ru = document.documentElement.lang === 'ru';
  const tr = (s, p) => {
    let out = (ru && RU[s]) || s;
    if (p) out = out.replace(/\{(\w+)\}/g, (m, k) => (p[k] !== undefined ? p[k] : m));
    return out;
  };

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  }

  let ws, myCid = null, groups = [], active = null, voiceRooms = {}, backoff = 1000;
  const logs = {}; // group id -> { list, more }
  const pins = {}; // group id -> pinned messages, newest pin first
  const unread = {};

  // ------------------------------------------------------------------ connection
  function connect() {
    setConn(tr('connecting…'));
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { backoff = 1000; setConn(''); };
    ws.onmessage = e => handle(JSON.parse(e.data));
    ws.onclose = e => {
      voiceCleanup(voice ? tr('Connection lost, you left the voice room.') : null);
      if (e.code === 4001) return;
      setConn(tr('disconnected, reconnecting…'));
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15000);
    };
  }
  const send = obj => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
  const setConn = text => { $('connState').textContent = text; };

  function toast(text, ok) {
    const box = el('div', { class: `toast${ok ? ' ok' : ''}` }, text);
    document.body.append(box);
    setTimeout(() => box.remove(), 6000);
  }

  function handle(m) {
    switch (m.t) {
      case 'hello':
        myCid = m.cid;
        me = { ...me, ...m.me, reactions: REACTIONS };
        for (const k of Object.keys(logs)) delete logs[k]; // reload after reconnects
        applyMe();
        setGroups(m.groups, m.voice, true);
        break;
      case 'groups': setGroups(m.groups, m.voice); break;
      case 'read': {
        // Read on another device or tab.
        const g = groups.find(x => x.id === m.group);
        if (g) g.lastRead = Math.max(g.lastRead || 0, m.id);
        const newest = logs[m.group]?.list.at(-1)?.id || 0;
        if (m.id >= newest) { unread[m.group] = 0; renderGroups(); }
        break;
      }
      case 'me': me = { ...me, ...m.me, reactions: REACTIONS }; applyMe(); break;
      case 'msg': onMessage(m.msg); break;
      case 'edit': updateMsg(m.group, m.id, x => { x.body = m.body; x.refs = m.refs; x.edited = true; }); break;
      case 'react': updateMsg(m.group, m.id, x => { x.reactions = m.reactions; }); break;
      case 'pinned': updateMsg(m.group, m.id, x => { x.pinned = m.on; }); break;
      case 'pins': pins[m.group] = m.pins; if (m.group === active) renderPins(); break;
      case 'del': {
        const h = logs[m.group];
        if (h) h.list = h.list.filter(x => x.id !== m.id);
        document.getElementById(`m${m.id}`)?.remove();
        break;
      }
      case 'voice': voiceRooms[m.group] = m.rooms; renderVoice(); break;
      case 'vjoined': onVoiceJoined(m); break;
      case 'vpeer-left': closePeer(m.cid); break;
      case 'vkicked': voiceCleanup(m.reason); break;
      case 'vforced': onForced(m); break;
      case 'rtc': onRtc(m.from, m.data); break;
      case 'err': joinedWant = null; toast(m.msg); break; // a refused group join must not open that group later
      case 'reported': toast(tr('Thank you. Admins will look at it.'), true); break;
      case 'notice': toast(m.text, true); break;
      case 'info': toast(m.msg, true); break;
      case 'joined': joinedWant = m.group || null; break;
      case 'kicked':
        voiceCleanup();
        $('messages').replaceChildren(el('div', { class: 'errmsg' }, m.reason));
        setTimeout(() => { location.href = '/'; }, 4000);
        break;
      default:
    }
  }

  const pad = n => String(n).padStart(2, '0');
  const hhmm = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  let unmuteTimer = null;
  function applyMe() {
    const box = $('msgInput');
    const muted = me.mutedUntil && me.mutedUntil > Date.now();
    const blocked = me.timebanned || muted;
    box.disabled = blocked;
    $('sendForm').querySelector('button').disabled = blocked;
    box.placeholder = me.timebanned ? tr('You are time-banned')
      : muted ? tr('Muted in chat until {time}', { time: hhmm(me.mutedUntil) })
        : tr('Message (Enter to send, Shift+Enter for a new line)');
    clearTimeout(unmuteTimer);
    if (muted) unmuteTimer = setTimeout(applyMe, Math.min(me.mutedUntil - Date.now() + 500, 2 ** 31 - 1));
    renderVoice();
  }

  // ------------------------------------------------------------------ groups & messages
  let joinedWant = null;
  function setGroups(list, voiceMap, fresh = false) {
    groups = list;
    for (const g of groups) if (g.id !== active) unread[g.id] = g.unread || 0;
    voiceRooms = voiceMap || {};
    const joined = joinedWant && groups.find(g => g.id === joinedWant);
    if (joined) joinedWant = null;
    if (!fresh && !joined && active && groups.some(g => g.id === active)) {
      const g = groups.find(x => x.id === active);
      $('groupTitle').textContent = g.name;
      $('memberList').replaceChildren(...g.members.map((u, i) => [i ? ', ' : '', el('a', { href: `/u/${encodeURIComponent(u.name)}`, class: 'name' }, u.name)]).flat());
      renderGroups();
      renderVoice();
      loadOpenGroups();
      return;
    }
    const wanted = joined?.id || Number(location.hash.slice(1)) || active || Number(localStorage.getItem('chat.group'));
    const pick = groups.find(g => g.id === wanted) || groups[0];
    renderGroups();
    loadOpenGroups();
    if (pick) selectGroup(pick.id, true);
    else {
      active = null;
      $('groupTitle').textContent = tr('No groups');
      $('messages').replaceChildren(el('p', null, tr('You are not in any group yet. Join one of the open groups listed on the left.')));
      $('memberList').textContent = '';
      renderPins();
    }
    renderVoice();
  }

  function renderGroups() {
    $('groupList').replaceChildren(...groups.map(g => el('li', { class: g.id === active ? 'active' : null, onclick: () => selectGroup(g.id) },
      g.name, unread[g.id] ? el('span', { class: 'unread' }, ` (${unread[g.id]})`) : null,
      voice && voice.gid === g.id ? ' ♪' : null)));
    const total = Object.values(unread).reduce((a, b) => a + b, 0);
    document.title = `${total ? `(${total}) ` : ''}${tr('Chat')}`;
  }

  async function selectGroup(id, force) {
    if (active === id && !force) return;
    active = id;
    unread[id] = 0;
    try { localStorage.setItem('chat.group', id); } catch { /* private mode */ }
    window.history.replaceState(null, '', `#${id}`);
    const g = groups.find(x => x.id === id);
    $('groupTitle').textContent = g ? g.name : '';
    $('memberList').replaceChildren(...(g ? g.members.map((u, i) => [i ? ', ' : '', el('a', { href: `/u/${encodeURIComponent(u.name)}`, class: 'name' }, u.name)]).flat() : []));
    renderGroups();
    renderVoice();
    renderPins();
    if (!logs[id]) {
      $('messages').replaceChildren(el('p', { class: 'muted' }, tr('loading…')));
      await loadHistory(id);
    }
    if (active === id) {
      newFrom[id] = (g && g.lastRead) || 0;
      renderMessages(true);
      renderPins();
      markRead();
    }
  }

  // Tells the server (and so your other devices) what you have seen.
  const readSent = {};
  const newFrom = {}; // group id -> messages after this id get a "New messages" line on opening
  function markRead() {
    if (!active || document.hidden) return;
    const newest = logs[active]?.list.at(-1)?.id || 0;
    if (newest > (readSent[active] || 0)) {
      readSent[active] = newest;
      const g = groups.find(x => x.id === active);
      if (g) g.lastRead = Math.max(g.lastRead || 0, newest);
      send({ t: 'read', group: active, id: newest });
    }
  }

  const loading = {}; // group id -> request in flight, so two quick calls share one fetch
  function loadHistory(id, before) {
    if (!before && loading[id]) return loading[id];
    const p = (async () => {
      const res = await fetch(`/api/chat/groups/${id}/messages${before ? `?before=${before}` : ''}`);
      if (!res.ok) { toast(tr('Could not load messages.')); return; }
      const data = await res.json();
      const h = logs[id] || (logs[id] = { list: [], more: false });
      h.list = before ? [...data.messages, ...h.list] : mergeNew(data.messages, h.list);
      h.more = data.more;
      if (data.pins) pins[id] = data.pins;
    })();
    if (!before) {
      loading[id] = p;
      p.finally(() => { delete loading[id]; });
    }
    return p;
  }
  const mergeNew = (fetched, existing) => {
    const seen = new Set(fetched.map(m => m.id));
    return [...fetched, ...existing.filter(m => !seen.has(m.id))].sort((a, b) => a.id - b.id);
  };
  const findMsg = (gid, id) => logs[gid]?.list.find(x => x.id === id);

  const daySep = at => el('div', { class: 'daysep' }, `— ${new Date(at).toLocaleDateString()} —`);

  function renderMessages(toBottom) {
    const box = $('messages');
    const h = logs[active];
    if (!h) return;
    const nodes = [];
    if (h.more) {
      nodes.push(el('div', { class: 'center' }, el('button', { class: 'linkbtn', onclick: async () => {
        const top = box.scrollHeight - box.scrollTop;
        await loadHistory(active, h.list[0]?.id);
        renderMessages(false);
        box.scrollTop = box.scrollHeight - top;
      } }, tr('[load older messages]'))));
    }
    let lastDay = '';
    let newLine = null;
    const after = newFrom[active] || 0;
    for (const m of h.list) {
      const day = new Date(m.at).toDateString();
      if (day !== lastDay) { nodes.push(daySep(m.at)); lastDay = day; }
      if (!newLine && after && m.id > after && m.author.id !== me.id) {
        newLine = el('div', { class: 'newsep' }, `— ${tr('New messages')} —`);
        nodes.push(newLine);
      }
      nodes.push(msgEl(m));
    }
    if (!h.list.length) nodes.push(el('p', { class: 'muted' }, tr('No messages yet. Say hi!')));
    box.replaceChildren(...nodes);
    if (toBottom) {
      if (newLine) newLine.scrollIntoView({ block: 'start' });
      else box.scrollTop = box.scrollHeight;
    }
  }

  function bodyEl(text, refs) {
    const body = el('span', { class: 'mbody' });
    text.split('\n').forEach((line, i) => {
      if (i) body.append('\n');
      const target = line.startsWith('>') && !/^>>\d/.test(line) ? body.appendChild(el('span', { class: 'quote' })) : body;
      line.split(/(https?:\/\/[^\s<>"]+|>>\d{1,10})/g).forEach((part, j) => {
        if (j % 2 === 0) { target.append(part); return; }
        if (part.startsWith('>>')) {
          const ref = refs && refs[part.slice(2)];
          target.append(el('a', { class: 'quotelink', href: ref ? `/${ref.slug}/thread/${ref.thread}#p${part.slice(2)}` : `/p/${part.slice(2)}`, target: '_blank', title: ref ? (ref.subject || ref.text) : null }, part));
        } else {
          target.append(el('a', { href: part, target: '_blank', rel: 'noopener noreferrer nofollow' }, part));
        }
      });
    });
    return body;
  }

  // Cards for the wall posts a message marks with >>123.
  function refCards(refs) {
    const list = Object.entries(refs || {});
    if (!list.length) return null;
    return el('div', { class: 'refcards' }, list.map(([id, r]) => el('a', { class: 'refcard', href: `/${r.slug}/thread/${r.thread}#p${id}`, target: '_blank' },
      r.thumb ? el('img', { src: r.thumb, alt: '', loading: 'lazy' }) : null,
      el('div', null, el('div', { class: 'refhead' }, `/${r.slug}/ No.${id}`), r.subject ? el('b', null, r.subject) : null,
        el('div', { class: 'muted' }, r.text.length > 120 ? `${r.text.slice(0, 119)}…` : r.text)))));
  }

  function msgEl(m) {
    const mine = m.author.id === me.id;
    const cap = m.author.role === 'root' ? ' ## Root' : m.author.role === 'senior' ? ` ## ${tr('Senior admin')}` : m.author.role === 'admin' ? ` ## ${tr('Admin')}` : '';
    const tools = el('span', { class: 'mtools' },
      el('button', { class: 'linkbtn', title: tr('React'), onclick: e => openPicker(e, m) }, '☺'),
      !mine ? el('button', { class: 'linkbtn', title: tr('Report'), onclick: e => openReport(e, m) }, '⚑') : null,
      mine && !me.timebanned ? el('button', { class: 'linkbtn', title: tr('Edit'), onclick: () => startEdit(m) }, '✎') : null,
      me.staff ? el('button', { class: 'linkbtn', title: m.pinned ? tr('Unpin') : tr('Pin'), onclick: () => send({ t: 'pin', id: m.id, on: !m.pinned }) }, '📌') : null,
      me.staff && !mine && me.timeouts ? el('button', { class: 'linkbtn', title: tr('Mute in chat'), onclick: e => openTimeout(e, m) }, '⏱') : null,
      mine || me.staff ? el('button', { class: 'linkbtn mdel', title: tr('Delete'), onclick: () => { if (confirm(tr('Delete this message?'))) send({ t: 'del', id: m.id }); } }, '×') : null);
    const reacts = m.reactions && m.reactions.length
      ? el('div', { class: 'mreacts' }, m.reactions.map(r => el('button', {
        class: `react${r.users.some(u => u.id === me.id) ? ' mine' : ''}`,
        title: r.users.map(u => u.name).join(', '),
        onclick: () => send({ t: 'react', id: m.id, emoji: r.e }),
      }, `${r.e} ${r.users.length}`)))
      : null;
    return el('div', { class: `msg${mine ? ' mine' : ''}${m.pinned ? ' pinnedmsg' : ''}`, id: `m${m.id}` },
      el('span', { class: 'mtime', title: new Date(m.at).toLocaleString() }, hhmm(m.at)), ' ',
      el('a', { class: 'name', href: `/u/${encodeURIComponent(m.author.name)}` }, m.author.name),
      cap ? el('strong', { class: `capcode ${m.author.role}` }, cap) : null, ': ', m.body ? bodyEl(m.body, m.refs) : null,
      refCards(m.refs),
      m.file ? fileEl(m.file) : null,
      m.pending ? el('span', { class: 'mpending' }, ` ⏳ ${tr('waiting for admin approval')}`) : null,
      m.edited ? el('span', { class: 'medited' }, ` ${tr('(edited)')}`) : null,
      m.pinned ? el('span', { class: 'mpin', title: tr('pinned') }, ' 📌') : null,
      tools, reacts);
  }

  // A picture, video or sound in a message.
  function fileEl(f) {
    if (f.kind === 'image') return el('a', { class: 'mfile', href: f.url, target: '_blank', rel: 'noopener' }, el('img', { src: f.url, alt: f.name, loading: 'lazy' }));
    if (f.kind === 'video') return el('div', { class: 'mfile' }, el('video', { src: f.url, controls: true, preload: 'metadata' }));
    return el('div', { class: 'mfile' }, el('audio', { src: f.url, controls: true, preload: 'metadata' }), el('div', { class: 'muted' }, f.name));
  }

  // Change a message in memory and redraw it (unless it is being edited right now).
  function updateMsg(gid, id, change) {
    const m = findMsg(gid, id);
    if (!m) return;
    change(m);
    const row = document.getElementById(`m${id}`);
    if (row && !row.classList.contains('editing')) row.replaceWith(msgEl(m));
  }

  function onMessage(m) {
    const h = logs[m.group];
    if (h && h.list.some(x => x.id === m.id)) {
      updateMsg(m.group, m.id, x => Object.assign(x, m));
      return;
    }
    if (h) h.list.push(m);
    if (m.group === active) {
      const box = $('messages');
      const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
      if (h) {
        box.querySelector('p.muted')?.remove();
        const last = h.list[h.list.length - 2];
        if (!last || new Date(last.at).toDateString() !== new Date(m.at).toDateString()) box.append(daySep(m.at));
        box.append(msgEl(m));
      }
      if (nearBottom || m.author.id === me.id) box.scrollTop = box.scrollHeight;
      if (document.hidden && m.author.id !== me.id) { unread[m.group] = (unread[m.group] || 0) + 1; renderGroups(); }
      else markRead();
    } else if (m.author.id !== me.id) {
      unread[m.group] = (unread[m.group] || 0) + 1;
      renderGroups();
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && active && unread[active]) { unread[active] = 0; renderGroups(); }
    if (!document.hidden) markRead();
  });

  // ------------------------------------------------------------------ reactions, editing, pins
  let picker = null;
  const closePicker = () => { picker?.remove(); picker = null; };
  // A small popup under the button that was clicked.
  function popup(e, node) {
    e.stopPropagation();
    closePicker();
    picker = node;
    document.body.append(picker);
    const r = e.currentTarget.getBoundingClientRect();
    picker.style.left = `${Math.max(4, Math.min(window.scrollX + r.left, window.scrollX + document.documentElement.clientWidth - picker.offsetWidth - 4))}px`;
    picker.style.top = `${window.scrollY + r.bottom + 4}px`;
  }
  const openPicker = (e, m) => popup(e, el('div', { class: 'picker' },
    REACTIONS.map(em => el('button', { class: 'pk', onclick: () => { send({ t: 'react', id: m.id, emoji: em }); closePicker(); } }, em))));

  function openReport(e, m) {
    const rule = el('select', null, el('option', { value: '' }, tr('— rule —')),
      RULES.map((r, i) => el('option', { value: i + 1 }, `${i + 1}. ${short(r, 50)}`)));
    const reason = el('input', { type: 'text', maxlength: 300, placeholder: tr('What is wrong') });
    popup(e, el('div', { class: 'picker reportBox' },
      el('div', { class: 'muted' }, tr('Report this message to admins')), rule, reason,
      el('button', { class: 'pk', onclick: () => { send({ t: 'report', id: m.id, rule: rule.value, reason: reason.value }); closePicker(); } }, tr('Send report'))));
    reason.focus();
  }
  const span = n => (n < 60 ? tr('{n} min', { n }) : n < 1440 ? tr('{n} h', { n: n / 60 }) : tr('{n} d', { n: n / 1440 }));
  function openTimeout(e, m) {
    const reason = el('input', { type: 'text', maxlength: 300, placeholder: tr('reason (optional)') });
    popup(e, el('div', { class: 'picker reportBox' }, el('div', { class: 'muted' }, tr('Mute {name} in chat for…', { name: m.author.name })), reason,
      el('div', null, me.timeouts.map(n => el('button', { class: 'pk', onclick: () => { send({ t: 'timeout', id: m.id, minutes: n, reason: reason.value }); closePicker(); } }, span(n))))));
    reason.focus();
  }
  document.addEventListener('click', e => { if (picker && !picker.contains(e.target)) closePicker(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closePicker(); });

  function startEdit(m) {
    const row = document.getElementById(`m${m.id}`);
    if (!row) return;
    const box = el('textarea', { class: 'editbox', rows: 2, maxlength: 2000 });
    box.value = m.body;
    const finish = () => editor.replaceWith(msgEl(findMsg(m.group, m.id) || m));
    const save = () => {
      const body = box.value.trim();
      if (body && body !== m.body) send({ t: 'edit', id: m.id, body });
      finish();
    };
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); finish(); }
    });
    const editor = el('div', { class: 'msg editing', id: `m${m.id}` }, box,
      el('div', { class: 'muted' }, tr('Enter to save, Esc to cancel'), ' ',
        el('button', { class: 'linkbtn', onclick: save }, tr('[save]')), ' ',
        el('button', { class: 'linkbtn', onclick: finish }, tr('[cancel]'))));
    row.replaceWith(editor);
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }

  const short = (s, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, ' ');
  let pinsOpen = false;
  function renderPins() {
    const bar = $('pinBar');
    const list = (active && pins[active]) || [];
    if (!list.length) { bar.hidden = true; bar.textContent = ''; return; }
    bar.hidden = false;
    const head = el('div', { class: 'pinhead', onclick: () => { pinsOpen = !pinsOpen; renderPins(); } },
      `📌 ${tr('Pinned')} (${list.length}): `, el('span', { class: 'pintext' }, `${list[0].author.name}: ${short(list[0].body)}`), ' ',
      el('span', { class: 'muted' }, pinsOpen ? '▲' : '▼'));
    const items = pinsOpen && el('ul', { class: 'pinlist' }, list.map(p => el('li', null,
      el('a', { href: `#m${p.id}`, onclick: e => { e.preventDefault(); jumpTo(p.id); } }, `${p.author.name}: ${short(p.body, 200)}`),
      me.staff ? [' ', el('button', { class: 'linkbtn', onclick: () => send({ t: 'pin', id: p.id, on: false }) }, tr('[unpin]'))] : null)));
    bar.replaceChildren(...[head, items].filter(Boolean));
  }
  function jumpTo(id) {
    const row = document.getElementById(`m${id}`);
    if (!row) { toast(tr('That message is further back in history. Load older messages to see it.')); return; }
    row.scrollIntoView({ block: 'center' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1600);
  }

  // ------------------------------------------------------------------ sending
  $('sendForm').addEventListener('submit', e => {
    e.preventDefault();
    const box = $('msgInput');
    const body = box.value.trim();
    if (!body || !active) return;
    if (!ws || ws.readyState !== 1) { toast(tr('Not connected yet. Try again in a moment.')); return; }
    send({ t: 'send', group: active, body });
    box.value = '';
  });
  $('msgInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('sendForm').requestSubmit();
    } else if (e.key === 'ArrowUp' && !e.target.value) {
      // Up arrow in an empty box edits your last message.
      const mine = (logs[active]?.list || []).filter(m => m.author.id === me.id).pop();
      if (mine) { e.preventDefault(); startEdit(mine); }
    }
  });

  // ------------------------------------------------------------------ joining groups, group settings
  // Open groups you are not in are listed under your groups, each with [join].
  let openLoad = 0;
  async function loadOpenGroups() {
    const mine = ++openLoad;
    let data = { groups: [] };
    try { const res = await fetch('/api/chat/browse'); if (res.ok) data = await res.json(); } catch { /* offline: try with the next group list */ }
    if (mine !== openLoad) return;
    const box = $('openGroups');
    box.hidden = !data.groups.length;
    box.replaceChildren(el('div', { class: 'muted' }, tr('Open groups you can join:')),
      el('ul', { class: 'grouplist' }, data.groups.map(g => el('li', null, g.name, ' ', el('span', { class: 'muted' }, tr('{n} members', { n: g.n })), ' ',
        el('button', { class: 'linkbtn', onclick: () => send({ t: 'gjoin', group: g.id }) }, tr('[join group]'))))));
  }

  $('groupMenuBtn').addEventListener('click', e => {
    const g = groups.find(x => x.id === active);
    if (!g) return;
    const about = g.visibility === 'staff' ? tr("Admins' chat: every admin is here, members never see it.")
      : g.visibility === 'hidden' ? tr('Hidden group: root adds people to it.') : tr('Open group: anyone can join it.');
    popup(e, el('div', { class: 'picker groupMenu' },
      el('b', null, g.name),
      el('div', null, about),
      g.everyone ? el('div', { class: 'muted' }, tr('Everyone who registers joins it automatically.')) : null,
      el('div', { class: 'muted' }, tr('Members: {names}', { names: g.members.map(m => m.name).join(', ') || '—' })),
      g.member && g.visibility !== 'staff'
        ? el('div', null, el('button', { class: 'pk', onclick: () => { if (confirm(tr('Leave the group "{name}"?', { name: g.name }))) send({ t: 'gleave', group: g.id }); closePicker(); } }, tr('Leave this group'))) : null,
      me.manageGroups ? el('div', null, el('a', { href: `/admin/groups#g${g.id}` }, tr('Manage this group (members, name, who can see it)'))) : null,
      el('div', { class: 'muted' }, tr('Voice settings (push to talk, noise suppression, screen sharing) appear under the voice room once you join it.'))));
  });

  // ------------------------------------------------------------------ files
  const attachInput = $('attachInput');
  attachInput.accept = me.upload?.accept || '';
  $('attachBtn').addEventListener('click', () => {
    if (!active) { toast(tr('Pick a group first.')); return; }
    attachInput.click();
  });
  attachInput.addEventListener('change', async () => {
    const file = attachInput.files[0];
    attachInput.value = '';
    if (!file || !active) return;
    const kind = file.type.split('/')[0];
    const limit = me.upload?.limits?.[kind];
    if (limit && file.size > limit) { toast(tr('Too big: the limit is {n} MB.', { n: Math.round(limit / 1048576) })); return; }
    const box = $('msgInput');
    const fd = new FormData();
    fd.set('_csrf', me.csrf);
    fd.set('group', active);
    fd.set('body', box.value.trim());
    fd.set('file', file);
    setConn(tr('uploading {name}…', { name: file.name }));
    try {
      const res = await fetch('/api/chat/upload', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || tr('Upload failed.'));
      box.value = '';
      if (data.pending) toast(tr('Sent. Admins will check the file first: until then only you see it.'), true);
    } catch (e) {
      toast(e.message || tr('Upload failed.'));
    } finally {
      setConn('');
    }
  });

  $('libraryBtn').addEventListener('click', async e => {
    const btn = e.currentTarget;
    if (!active) { toast(tr('Pick a group first.')); return; }
    const res = await fetch('/api/chat/library');
    const data = res.ok ? await res.json() : { files: [] };
    const fake = { stopPropagation() {}, currentTarget: btn };
    popup(fake, el('div', { class: 'picker library' },
      el('div', { class: 'muted' }, data.files.length ? tr('Approved files from your groups. Click one to send it here.') : tr('No approved files yet.')),
      el('div', { class: 'libgrid' }, data.files.map(f => el('button', { class: 'libitem', title: f.name, onclick: () => {
        send({ t: 'sendfile', group: active, file: f.id, body: $('msgInput').value.trim() });
        $('msgInput').value = '';
        closePicker();
      } }, f.kind === 'image' ? el('img', { src: f.url, alt: '', loading: 'lazy' }) : el('span', null, `${f.kind === 'video' ? '🎬' : '🎵'} ${f.name}`))))));
  });

  // ------------------------------------------------------------------ voice
  let voice = null; // { gid, room, stream, peers: Map<cid, peer>, muted, forced, hidden, ice, screen }
  let audioCtx = null;
  const meters = new Map(); // cid -> { analyser, buf }
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem(`voice.${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(`voice.${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  // Your voice settings, remembered in this browser.
  const prefs = { mode: store.get('mode', 'open'), key: store.get('key', 'Backquote'), ns: store.get('ns', true), gate: store.get('gate', false), gateLevel: store.get('gateLevel', 0.02) };
  const volumeOf = uid => store.get(`vol.${uid}`, 1);
  let pttHeld = false, gateOpen = true;

  const memberByCid = cid => {
    for (const list of Object.values(voiceRooms)) for (const r of list) { const m = r.members.find(x => x.cid === cid); if (m) return m; }
    return null;
  };

  let voiceRedrawWaits = false;
  let sliderHeld = false;
  document.addEventListener('pointerdown', e => { if (e.target.type === 'range') sliderHeld = true; });
  const letGo = () => {
    if (!sliderHeld) return;
    sliderHeld = false;
    if (voiceRedrawWaits) { voiceRedrawWaits = false; renderVoice(); }
  };
  document.addEventListener('pointerup', letGo);
  document.addEventListener('pointercancel', letGo);
  function renderVoice() {
    const box = $('voiceList');
    // A volume or gate slider held down: redraw when it is let go, not under the finger.
    if (sliderHeld) { voiceRedrawWaits = true; return; }
    if (me.voice === false) { box.replaceChildren(el('p', { class: 'muted' }, tr('Voice rooms are turned off on this site.'))); renderVoiceBar(); return; }
    if (!active) { box.textContent = ''; renderVoiceBar(); return; }
    const rooms = voiceRooms[active] || [];
    box.replaceChildren(...rooms.map(r => {
      const here = voice && voice.gid === active && voice.room === r.id;
      const seen = r.members.filter(p => !p.hidden);
      return el('div', { class: `vroom${here ? ' here' : ''}` },
        el('div', { class: 'vname' }, `♪ ${tr('Voice {n}', { n: r.n })} `, el('span', { class: 'muted' }, seen.length ? `(${seen.length})` : tr('(empty)')), ' ',
          here ? el('button', { class: 'linkbtn', onclick: leaveVoice }, tr('[leave]'))
            : [el('button', { class: 'linkbtn', disabled: me.timebanned || null, onclick: () => joinVoice(active, r.id) }, tr('[join]')),
              me.staff ? [' ', el('button', { class: 'linkbtn', title: tr('Listen without being seen or heard'), onclick: () => joinVoice(active, r.id, true) }, tr('[listen 👁]'))] : null]),
        r.members.length ? el('ul', { class: 'vmembers' }, r.members.map(p => memberRow(p, here))) : null);
    }));
    if (voice) {
      for (const [cid, peer] of voice.peers) {
        const m = memberByCid(cid);
        if (peer.audio) peer.audio.muted = !m || !!m.forced || (!me.staff && !!m.hidden);
      }
      updatePeerState();
    }
    // A screen whose owner stopped sharing goes away.
    for (const tile of document.querySelectorAll('.screenTile')) {
      const m = memberByCid(tile.dataset.cid);
      if (tile.dataset.cid !== myCid && (!m || !m.screen)) hideScreen(tile.dataset.cid);
    }
    renderVoiceBar();
  }

  function memberRow(p, here) {
    const self = p.cid === myCid;
    const icons = `${p.hidden ? ' 👁' : ''}${p.screen ? ' 🖥' : ''}${p.forced ? ' 🔇' : p.muted ? ' 🔕' : ''}`;
    return el('li', { 'data-cid': p.cid, class: p.muted ? 'muted' : null },
      p.name, self ? tr(' (you)') : '', icons,
      here && !self ? volumeSlider(p) : null,
      me.staff && !self && !p.hidden ? el('button', { class: 'linkbtn vforce', title: p.forced ? tr('Let them talk') : tr('Mute for everyone'),
        onclick: () => send({ t: 'vforce', cid: p.cid, on: !p.forced }) }, p.forced ? '🔈' : '🔇') : null);
  }

  function volumeSlider(p) {
    const input = el('input', { type: 'range', min: 0, max: 100, value: Math.round(volumeOf(p.uid) * 100), class: 'vvol', title: tr('Volume') });
    input.addEventListener('input', () => {
      const v = Number(input.value) / 100;
      store.set(`vol.${p.uid}`, v);
      const peer = voice?.peers.get(p.cid);
      if (peer?.audio) peer.audio.volume = v;
    });
    return input;
  }

  const linkedText = () => {
    const peers = [...voice.peers].filter(([cid]) => { const m = memberByCid(cid); return m && !m.hidden; }).map(([, p]) => p);
    return peers.length ? tr('linked with {a} of {b}', { a: peers.filter(p => p.pc.connectionState === 'connected').length, b: peers.length }) : tr('waiting for others…');
  };

  function renderVoiceBar() {
    const bar = $('voiceBar');
    if (!voice) { bar.textContent = ''; return; }
    const g = groups.find(x => x.id === voice.gid);
    const room = (voiceRooms[voice.gid] || []).find(r => r.id === voice.room);
    const head = el('div', null, tr('In voice: '), el('b', null, `${g ? g.name : '?'} / ${tr('Voice {n}', { n: room ? room.n : '?' })}`),
      voice.hidden ? el('span', { class: 'muted' }, ` (${tr('invisible, listening')})`) : null);
    const state = el('div', { class: 'muted', id: 'peerState' }, linkedText());
    if (voice.hidden) { bar.replaceChildren(head, state, el('div', { class: 'vrow' }, el('button', { onclick: leaveVoice }, tr('Leave')))); return; }
    const modeSel = el('select', { onchange: e => { prefs.mode = e.target.value; store.set('mode', prefs.mode); applyMic(); renderVoiceBar(); } },
      el('option', { value: 'open', selected: prefs.mode === 'open' || null }, tr('Open mic')),
      el('option', { value: 'ptt', selected: prefs.mode === 'ptt' || null }, tr('Push to talk')));
    const pttRow = prefs.mode === 'ptt' ? el('div', { class: 'vrow' },
      el('button', { class: `ptt${pttHeld ? ' held' : ''}`, onpointerdown: e => { e.preventDefault(); setPtt(true); }, onpointerup: () => setPtt(false), onpointerleave: () => setPtt(false) }, tr('Hold to talk')), ' ',
      el('span', { class: 'muted' }, tr('or hold the key')), ' ', el('button', { class: 'linkbtn', onclick: pickKey }, `[${keyName(prefs.key)}]`)) : null;
    const ns = el('label', null, el('input', { type: 'checkbox', checked: prefs.ns || null, onchange: e => { prefs.ns = e.target.checked; store.set('ns', prefs.ns); applyNoise(); } }), ' ', tr('Noise suppression'));
    const gate = el('label', { title: tr('Sends nothing while you are quiet, so keyboard and room noise stay out') },
      el('input', { type: 'checkbox', checked: prefs.gate || null, onchange: e => { prefs.gate = e.target.checked; store.set('gate', prefs.gate); gateOpen = true; applyMic(); renderVoiceBar(); } }), ' ', tr('Noise gate'));
    const level = prefs.gate ? el('input', { type: 'range', min: 1, max: 15, value: Math.round(prefs.gateLevel * 200), class: 'vvol', title: tr('Gate threshold'),
      oninput: e => { prefs.gateLevel = Number(e.target.value) / 200; store.set('gateLevel', prefs.gateLevel); } }) : null;
    bar.replaceChildren(head, state,
      voice.forced ? el('div', { class: 'warn' }, tr('An admin muted you in this room.')) : null,
      el('div', { class: 'vrow' },
        el('button', { onclick: toggleMute, disabled: voice.forced || null }, voice.muted ? tr('Unmute') : tr('Mute')), ' ',
        el('button', { onclick: voice.screen ? stopScreen : startScreen }, voice.screen ? tr('Stop sharing') : tr('Share screen')), ' ',
        el('button', { onclick: leaveVoice }, tr('Leave'))),
      el('div', { class: 'vrow' }, modeSel), pttRow,
      el('div', { class: 'vrow' }, ns), el('div', { class: 'vrow' }, gate, ' ', level));
  }
  const updatePeerState = () => {
    const s = $('peerState');
    if (s && voice) s.textContent = linkedText();
  };

  // ---- the microphone: muted, admin-muted, push-to-talk and the noise gate all decide together
  let shownMuted = null;
  function applyMic() {
    if (!voice || !voice.stream) return;
    const talk = !voice.muted && !voice.forced && (prefs.mode !== 'ptt' || pttHeld) && (!prefs.gate || gateOpen);
    voice.stream.getAudioTracks().forEach(track => { track.enabled = talk; });
    const silent = voice.muted || voice.forced || (prefs.mode === 'ptt' && !pttHeld);
    if (silent !== shownMuted && !voice.forced) { shownMuted = silent; send({ t: 'vmute', muted: silent }); }
  }
  function setPtt(on) {
    if (pttHeld === on) return;
    pttHeld = on;
    applyMic();
    document.querySelector('#voiceBar .ptt')?.classList.toggle('held', on);
  }
  const keyName = code => code.replace(/^Key|^Digit/, '').replace('Backquote', '`');
  let pickingKey = false;
  function pickKey() {
    pickingKey = true;
    toast(tr('Press the key you want to hold for talking.'), true);
  }
  // Typing text: the push-to-talk key is a letter then. Sliders, checkboxes and buttons do not count.
  const typing = e => e.target.tagName === 'TEXTAREA' || e.target.isContentEditable
    || (e.target.tagName === 'INPUT' && /^(text|search|email|password|number|tel|url)$/.test(e.target.type));
  document.addEventListener('keydown', e => {
    if (pickingKey) { e.preventDefault(); pickingKey = false; prefs.key = e.code; store.set('key', e.code); renderVoiceBar(); return; }
    if (voice && prefs.mode === 'ptt' && e.code === prefs.key && !typing(e)) { e.preventDefault(); setPtt(true); }
  });
  document.addEventListener('keyup', e => { if (e.code === prefs.key) setPtt(false); });
  window.addEventListener('blur', () => setPtt(false));

  function applyNoise() {
    const track = voice?.stream?.getAudioTracks()[0];
    track?.applyConstraints({ echoCancellation: true, autoGainControl: true, noiseSuppression: prefs.ns }).catch(() => {});
  }

  // The noise gate listens to a copy of the microphone (the real one is switched off while quiet).
  let gateMeter = null, quietSince = 0;
  function startGate() {
    const track = voice?.stream?.getAudioTracks()[0];
    if (!track || !audioCtx) return;
    const probe = new MediaStream([track.clone()]);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    audioCtx.createMediaStreamSource(probe).connect(analyser);
    gateMeter = { analyser, buf: new Uint8Array(analyser.fftSize), probe };
  }
  setInterval(() => {
    if (!voice || !gateMeter || !prefs.gate) return;
    if (audioCtx?.state !== 'running') { if (!gateOpen) { gateOpen = true; applyMic(); } return; }
    gateMeter.analyser.getByteTimeDomainData(gateMeter.buf);
    let sum = 0;
    for (const v of gateMeter.buf) sum += ((v - 128) / 128) ** 2;
    if (Math.sqrt(sum / gateMeter.buf.length) > prefs.gateLevel) {
      quietSince = 0;
      if (!gateOpen) { gateOpen = true; applyMic(); }
    } else {
      quietSince = quietSince || Date.now();
      if (gateOpen && Date.now() - quietSince > 350) { gateOpen = false; applyMic(); }
    }
  }, 50);

  // ---- joining and leaving
  let joiningVoice = false;
  async function joinVoice(gid, room, hidden = false) {
    if (joiningVoice) return;
    joiningVoice = true;
    try { await joinVoiceNow(gid, room, hidden); } finally { joiningVoice = false; }
  }
  async function joinVoiceNow(gid, room, hidden) {
    if (!window.RTCPeerConnection || (!hidden && !navigator.mediaDevices?.getUserMedia)) {
      toast(tr('Voice needs a secure (https) connection and a browser with microphone support.'));
      return;
    }
    if (voice) leaveVoice();
    let stream = null;
    if (!hidden) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: prefs.ns, autoGainControl: true }, video: false });
      } catch (e) {
        toast(tr('No microphone access: {err}', { err: e.message }));
        return;
      }
    }
    audioCtx = audioCtx || new AudioContext();
    audioCtx.resume().catch(() => {});
    voice = { gid, room, stream, peers: new Map(), muted: false, forced: false, hidden, ice: [], screen: null };
    gateOpen = true;
    shownMuted = null;
    applyMic();
    if (stream) startGate();
    send({ t: 'vjoin', group: gid, room, hidden });
  }

  function onVoiceJoined(m) {
    if (!voice) { send({ t: 'vleave' }); return; }
    voice.gid = m.group;
    voice.room = m.room;
    voice.ice = m.ice;
    if (m.forced) { voice.forced = true; voice.muted = true; applyMic(); }
    if (voice.stream) meter(myCid, voice.stream);
    for (const cid of m.peers) makePeer(cid, true);
    renderVoice();
    renderGroups();
  }

  function makePeer(cid, initiator) {
    const pc = new RTCPeerConnection({ iceServers: voice.ice });
    const peer = { pc, chain: Promise.resolve(), audio: null, screenSender: null, again: false };
    voice.peers.set(cid, peer);
    if (voice.stream) voice.stream.getTracks().forEach(track => pc.addTrack(track, voice.stream));
    else pc.addTransceiver('audio', { direction: 'recvonly' }); // listening only
    if (voice.screen) {
      peer.screenSender = pc.addTrack(voice.screen.getVideoTracks()[0], voice.screen);
      if (!initiator) peer.again = true; // their offer has no video yet: ask again after answering
    }
    pc.onicecandidate = e => { if (e.candidate) send({ t: 'rtc', to: cid, data: { cand: e.candidate } }); };
    pc.ontrack = e => {
      if (e.track.kind === 'video') {
        const stream = e.streams[0] || new MediaStream([e.track]);
        showScreen(cid, stream);
        e.track.onmute = () => hideScreen(cid);
        e.track.onunmute = () => showScreen(cid, stream);
        e.track.onended = () => hideScreen(cid);
        return;
      }
      if (!peer.audio) {
        peer.audio = new Audio();
        peer.audio.autoplay = true;
        $('audioSink').append(peer.audio);
      }
      peer.audio.srcObject = e.streams[0];
      peer.audio.volume = volumeOf(memberByCid(cid)?.uid);
      peer.audio.play().catch(() => {});
      meter(cid, e.streams[0]);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && initiator) negotiate(cid, peer, { iceRestart: true });
      if (pc.connectionState === 'connected') tuneBitrate();
      updatePeerState();
    };
    if (initiator) negotiate(cid, peer);
    updatePeerState();
    return peer;
  }

  function negotiate(cid, peer, opts) {
    peer.chain = peer.chain.then(async () => {
      await peer.pc.setLocalDescription(await peer.pc.createOffer(opts));
      send({ t: 'rtc', to: cid, data: { sdp: peer.pc.localDescription } });
    }).catch(e => console.warn('offer', e));
  }

  // More people, less sound quality each: keeps big rooms within normal home connections.
  function tuneBitrate() {
    if (!voice) return;
    const n = voice.peers.size;
    const kbps = n > 10 ? 24 : n > 5 ? 32 : 48;
    for (const { pc } of voice.peers.values()) {
      for (const s of pc.getSenders()) {
        if (s.track?.kind !== 'audio') continue;
        const p = s.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = kbps * 1000;
        s.setParameters(p).catch(() => {});
      }
    }
  }

  function onRtc(from, data) {
    if (!voice || !data) return;
    const peer = voice.peers.get(from) || makePeer(from, false);
    // Handle signalling messages one at a time, in order.
    peer.chain = peer.chain.then(async () => {
      if (data.sdp) {
        if (data.sdp.type === 'offer' && peer.pc.signalingState !== 'stable') {
          // Both sides offered at once (e.g. two screens shared together): one side gives way and asks again afterwards.
          if (myCid < from) return;
          await peer.pc.setLocalDescription({ type: 'rollback' });
          peer.again = true;
        }
        await peer.pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          await peer.pc.setLocalDescription(await peer.pc.createAnswer());
          send({ t: 'rtc', to: from, data: { sdp: peer.pc.localDescription } });
          if (peer.again) { peer.again = false; negotiate(from, peer); }
        }
      } else if (data.cand) {
        try { await peer.pc.addIceCandidate(data.cand); } catch { /* stale candidate */ }
      }
    }).catch(e => console.warn('rtc', e));
  }

  function closePeer(cid) {
    hideScreen(cid);
    if (!voice) return;
    const peer = voice.peers.get(cid);
    if (!peer) return;
    peer.pc.close();
    peer.audio?.remove();
    voice.peers.delete(cid);
    meters.delete(cid);
    tuneBitrate();
    updatePeerState();
  }

  function leaveVoice() {
    send({ t: 'vleave' });
    voiceCleanup();
  }

  function voiceCleanup(reason) {
    if (!voice) { if (reason) toast(reason); return; }
    if (voice.screen) voice.screen.getTracks().forEach(track => track.stop());
    for (const cid of [...voice.peers.keys()]) closePeer(cid);
    voice.stream?.getTracks().forEach(track => track.stop());
    gateMeter?.probe.getTracks().forEach(track => track.stop());
    gateMeter = null;
    for (const tile of document.querySelectorAll('.screenTile')) tile.remove();
    $('screens').hidden = true;
    meters.clear();
    voice = null;
    pttHeld = false;
    if (reason) toast(reason);
    renderVoice();
    renderGroups();
  }

  function toggleMute() {
    if (!voice || voice.forced) return;
    voice.muted = !voice.muted;
    applyMic();
    send({ t: 'vmute', muted: voice.muted });
    renderVoiceBar();
  }

  function onForced(m) {
    if (!voice) return;
    voice.forced = m.on;
    if (m.on) voice.muted = true;
    applyMic();
    renderVoiceBar();
    toast(m.on ? tr('{name} muted you in voice.', { name: m.by }) : tr('{name} let you talk again.', { name: m.by }), !m.on);
  }

  // ---- screen sharing (video goes to everyone in the room)
  async function startScreen() {
    if (!voice || voice.hidden || voice.screen) return;
    if (!navigator.mediaDevices?.getDisplayMedia) { toast(tr('This browser cannot share the screen.')); return; }
    let screen;
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
    } catch {
      return; // cancelled
    }
    if (!voice) { screen.getTracks().forEach(track => track.stop()); return; }
    voice.screen = screen;
    const track = screen.getVideoTracks()[0];
    track.onended = stopScreen; // the browser's own "Stop sharing" button
    for (const [cid, peer] of voice.peers) {
      peer.screenSender = peer.pc.addTrack(track, screen);
      negotiate(cid, peer);
    }
    send({ t: 'vscreen', on: true });
    showScreen(myCid, screen);
    renderVoiceBar();
  }

  function stopScreen() {
    if (!voice?.screen) return;
    voice.screen.getTracks().forEach(track => track.stop());
    voice.screen = null;
    for (const [cid, peer] of voice.peers) {
      if (!peer.screenSender) continue;
      try { peer.pc.removeTrack(peer.screenSender); } catch { /* closed */ }
      peer.screenSender = null;
      negotiate(cid, peer);
    }
    send({ t: 'vscreen', on: false });
    hideScreen(myCid);
    renderVoiceBar();
  }

  function showScreen(cid, stream) {
    const box = $('screens');
    let tile = box.querySelector(`.screenTile[data-cid="${cid}"]`);
    if (!tile) {
      const video = el('video', { autoplay: true, playsinline: true, title: tr('Click: full screen') });
      video.muted = true;
      video.addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : video.requestFullscreen?.()));
      const who = cid === myCid ? tr('Your screen') : (memberByCid(cid)?.name || '?');
      tile = el('div', { class: 'screenTile', 'data-cid': cid }, el('div', { class: 'screenName' }, `🖥 ${who}`), video);
      box.append(tile);
    }
    const video = tile.querySelector('video');
    if (video.srcObject !== stream) video.srcObject = stream;
    video.play().catch(() => {});
    box.hidden = false;
  }

  function hideScreen(cid) {
    const box = $('screens');
    box.querySelector(`.screenTile[data-cid="${cid}"]`)?.remove();
    if (!box.querySelector('.screenTile')) box.hidden = true;
  }

  // Green highlight on whoever is talking.
  function meter(cid, stream) {
    if (!audioCtx || !cid) return;
    try {
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
      meters.set(cid, { analyser, buf: new Uint8Array(analyser.fftSize) });
    } catch { /* no meter, no problem */ }
  }
  setInterval(() => {
    if (!meters.size) return; // nothing to do outside voice
    for (const [cid, { analyser, buf }] of meters) {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      const li = document.querySelector(`li[data-cid="${cid}"]`);
      if (li) li.classList.toggle('speaking', Math.sqrt(sum / buf.length) > 0.03);
    }
  }, 150);

  window.addEventListener('beforeunload', () => { if (voice) send({ t: 'vleave' }); });

  const ref = new URLSearchParams(location.search).get('ref');
  if (/^\d{1,10}$/.test(ref || '')) {
    $('msgInput').value = `>>${ref} `;
    window.history.replaceState(null, '', location.pathname + location.hash);
  }

  applyMe();
  connect();
})();
