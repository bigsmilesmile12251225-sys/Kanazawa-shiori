/* ⑧ 精算: 旅行のあとで、だれがいくら払ったかをまとめ、2人の貸し借りを計算する
 *
 * - 交通・宿泊・お土産(実際の金額があるもの)の金額は各タブからそのまま取り込む(金額を直すときは元のタブで)
 * - 追加費用は「交通」「宿泊」「その他」の各欄に、このページで追加する
 * - 各費用に「払った人(自分/妻)」と「負担(共通=折半 / 自分 / 妻)」を付ける
 * - しおりには載せない
 */
(function (App) {
  'use strict';
  const { U } = App;
  const M = {};

  const SECTIONS = [
    { key: 'transport', label: '交通', icon: '🚄', from: '交通タブから', add: '＋ 交通の追加費用', ph: '例: タクシー(金沢駅→宿)' },
    { key: 'hotel', label: '宿泊', icon: '🏨', from: '宿・食事タブから', add: '＋ 宿泊の追加費用', ph: '例: 入湯税、追加の飲み物' },
    { key: 'souvenir', label: 'お土産', icon: '🎁', from: 'お土産タブから', add: '', ph: '' }, // 追加はお土産タブで
    { key: 'other', label: 'その他', icon: '🧾', from: '', add: '＋ その他の費用(食事・入場料など)', ph: '例: 21世紀美術館の入場料' },
  ];
  const OTHER = SECTIONS.find((s) => s.key === 'other');
  const EXTRA_SECTIONS = SECTIONS.filter((s) => s.add); // 追加費用を入れられる欄
  const PEOPLE = ['me', 'wife'];
  const PAYERS = ['me', 'wife', 'each']; // each = 各自で払った(精算には含めない)
  const payerLabel = (key) => (key === 'each' ? '各自' : App.giverLabel(key));
  const SHARES = ['both', 'me', 'wife'];

  const st = () => App.data.settlement;
  const name = (key) => App.giverLabel(key);
  const shareLabel = (key) => (key === 'both' ? '共通(折半)' : `${name(key)}個人`);
  // お土産の負担は、まだ選んでいなければ「だれのお土産」(共通/自分/妻)に合わせる
  const defaultShare = (id) => {
    const s = App.data.souvenirs.find((x) => x.id === id);
    return s && SHARES.includes(s.giver) ? s.giver : 'both';
  };
  const tracedOf = (id) => st().traced[id] || { payer: '', share: defaultShare(id) };

  // 精算の対象になる費用をすべて並べる(交通 → 宿泊 → 追加費用)
  M.lines = () => {
    const d = App.data;
    const lines = [];
    U.sortByDayTime(d.transport, 'depTime').forEach((t) => {
      const s = tracedOf(t.id);
      lines.push({
        id: t.id, kind: 'traced', mod: 'transport', section: 'transport',
        title: `${t.from} → ${t.to}`,
        sub: [App.modules.transport.whenText(t), t.trainName].filter(Boolean).join(' '),
        amount: t.price, payer: s.payer, share: s.share, memo: '',
      });
    });
    d.hotels.forEach((h) => {
      const s = tracedOf(h.id);
      lines.push({
        id: h.id, kind: 'traced', mod: 'stay', section: 'hotel',
        title: h.name, sub: App.modules.stay.nightsLabel(h.nights),
        amount: h.price, payer: s.payer, share: s.share, memo: '',
      });
    });
    // お土産は「実際の金額」が入っているものだけ取り込む
    d.souvenirs.filter((s) => U.toNum(s.actual)).forEach((sv) => {
      const s = tracedOf(sv.id);
      lines.push({
        id: sv.id, kind: 'traced', mod: 'souvenir', section: 'souvenir',
        title: sv.item,
        sub: [sv.category === 'ours' ? '自分たち用' : (sv.recipient ? `${sv.recipient}へ` : ''), `👤 ${App.giverLabel(sv.giver)}のお土産`].filter(Boolean).join(' ・ '),
        amount: sv.actual, payer: s.payer, share: s.share, memo: '',
      });
    });
    st().extras.forEach((x) => {
      lines.push({
        id: x.id, kind: 'extra', section: x.category,
        title: x.title, sub: x.day >= 0 ? U.dayLabel(d.trip.startDate, x.day) : '',
        amount: x.amount, payer: x.payer, share: x.share, memo: x.memo,
      });
    });
    return lines;
  };

  const other = (p) => (p === 'me' ? 'wife' : 'me');

  // 2人の貯金: それぞれが出した額と、受け取った人
  M.savings = () => {
    const s = st().savings;
    const put = s.split === 'custom'
      ? { me: U.toNum(s.me), wife: U.toNum(s.wife) }
      : { me: U.toNum(s.amount) / 2, wife: U.toNum(s.amount) / 2 };
    const amount = put.me + put.wife;
    // 受け取った人は、相手が出した分をすでにもらったことになる
    const adj = { me: 0, wife: 0 };
    if (amount && s.receiver) {
      adj[s.receiver] = -put[other(s.receiver)];
      adj[other(s.receiver)] = put[other(s.receiver)];
    }
    return { amount, put, receiver: s.receiver, adj };
  };

  // 払った額・負担する額・貸し借り(balance > 0 なら 妻 → 自分 へ払う)。貯金の受け取りも差し引く
  M.calc = (lines) => {
    const r = { total: 0, each: 0, paid: { me: 0, wife: 0 }, owe: { me: 0, wife: 0 }, byShare: { both: 0, me: 0, wife: 0 }, noPayer: 0, noAmount: 0 };
    lines.forEach((l) => {
      const a = U.toNum(l.amount);
      if (!a) { r.noAmount++; return; }
      if (!l.payer) { r.noPayer++; return; }
      r.total += a;
      // 各自で払った分は合計にだけ入れ、貸し借りの計算には入れない
      if (l.payer === 'each') { r.each += a; return; }
      r.paid[l.payer] += a;
      r.byShare[l.share] += a;
      if (l.share === 'both') {
        r.owe.me += a / 2;
        r.owe.wife += a / 2;
      } else {
        r.owe[l.share] += a;
      }
    });
    r.savings = M.savings();
    r.balance = Math.round(r.paid.me - r.owe.me + r.savings.adj.me); // 1円未満は四捨五入
    return r;
  };

  // 「妻 → 自分 へ 12,345円」(表示は呼び名)
  function answer(r) {
    if (!r.total && !r.savings.adj.me) return { text: 'まだ精算する費用がありません', who: '', amount: 0 };
    if (r.balance === 0) return { text: '貸し借りはありません', who: '', amount: 0 };
    const [from, to] = r.balance > 0 ? ['wife', 'me'] : ['me', 'wife'];
    return { text: `${name(from)} → ${name(to)} へ`, who: `${name(from)}から${name(to)}へ`, amount: Math.abs(r.balance) };
  }

  M.summaryText = () => {
    const r = M.calc(M.lines());
    const a = answer(r);
    return [
      `【${App.data.trip.title || '旅行'} 精算】`,
      `合計 ${U.yen(r.total)}`,
      `${name('me')}が払った ${U.yen(r.paid.me)} / ${name('wife')}が払った ${U.yen(r.paid.wife)}`,
      `共通分 ${U.yen(r.byShare.both)}(1人 ${U.yen(Math.round(r.byShare.both / 2))})`,
      `${name('me')}個人 ${U.yen(r.byShare.me)} / ${name('wife')}個人 ${U.yen(r.byShare.wife)}`,
      r.each ? `各自で払った分 ${U.yen(r.each)}(精算には含めない)` : '',
      savingsText(r.savings),
      a.amount ? `→ ${a.who} ${U.yen(a.amount)}` : `→ ${a.text}`,
    ].filter(Boolean).join('\n');
  };

  // 「貯金 108,000円を(自分)が受け取り済み(妻の分 54,000円を差し引き)」
  function savingsText(sv) {
    if (!sv.amount) return '';
    const who = `(${name('me')} ${U.yen(Math.round(sv.put.me))}・${name('wife')} ${U.yen(Math.round(sv.put.wife))})`;
    if (!sv.receiver) return `2人の貯金 ${U.yen(sv.amount)}${who}はまだ受け取っていません(精算には入れていません)`;
    const o = other(sv.receiver);
    return `2人の貯金 ${U.yen(sv.amount)}${who}を${name(sv.receiver)}が受け取り済み → ${name(o)}が出した ${U.yen(Math.round(sv.put[o]))} を差し引き`;
  }

  // スマホで見やすい精算の画像(しおりのスマホ画像と同じ幅390px・縦長)
  function imageHtml() {
    const lines = M.lines();
    const r = M.calc(lines);
    const ans = answer(r);
    const kv = (k, v, cls) => `<div class="ss-kv"><span>${k}</span><b class="${cls || ''}">${v}</b></div>`;
    const person = (p) => {
      const adj = Math.round(r.savings.adj[p]);
      const diff = Math.round(r.paid[p] - r.owe[p] + r.savings.adj[p]);
      return `
        <div class="ss-person">
          <div class="ss-person-name">👤 ${U.esc(name(p))}</div>
          ${kv('払った額', U.yen(r.paid[p]))}
          ${kv('負担する額', U.yen(Math.round(r.owe[p])))}
          ${adj ? kv('貯金分', `${adj > 0 ? '+' : ''}${U.yen(adj)}`) : ''}
          ${kv('差額', `${diff > 0 ? '+' : ''}${U.yen(diff)}`, diff < 0 ? 'ss-minus' : 'ss-plus')}
        </div>`;
    };
    const row = (l) => {
      const a = U.toNum(l.amount);
      const who = !l.payer ? '<span class="ss-warn">払った人が未設定(計算に入っていません)</span>'
        : l.payer === 'each' ? '各自で支払い(精算に含めない)'
          : `${U.esc(name(l.payer))}が支払い ・ ${U.esc(shareLabel(l.share))}${l.share === 'both' ? `(1人 ${U.yen(Math.round(a / 2))})` : ''}`;
      return `
        <div class="ss-row">
          <div class="ss-row-main"><span class="ss-row-title">${U.esc(l.title)}</span><b class="ss-row-amount">${U.yen(a)}</b></div>
          <div class="ss-row-sub">${who}</div>
        </div>`;
    };
    const sections = SECTIONS.map((sec) => {
      const ls = lines.filter((l) => l.section === sec.key && U.toNum(l.amount));
      if (!ls.length) return '';
      const sub = ls.reduce((s, l) => s + U.toNum(l.amount), 0);
      return `
        <div class="ss-sec">
          <div class="ss-sec-head"><span>${sec.icon} ${sec.label}</span><span>${U.yen(sub)}</span></div>
          ${ls.map(row).join('')}
        </div>`;
    }).join('');
    const sv = savingsText(r.savings);
    return `
      <div class="ss-answer">
        ${st().done ? '<div class="ss-done">✅ 精算済み</div>' : ''}
        <div class="ss-answer-text">${U.esc(ans.text)}</div>
        ${ans.amount ? `<div class="ss-answer-amount">${U.yen(ans.amount)}</div>` : ''}
      </div>
      <div class="ss-people">${person('me')}${person('wife')}</div>
      <div class="ss-note">合計 ${U.yen(r.total)}(共通分 ${U.yen(r.byShare.both)} / ${U.esc(name('me'))}個人 ${U.yen(r.byShare.me)} / ${U.esc(name('wife'))}個人 ${U.yen(r.byShare.wife)}${r.each ? ` / 各自 ${U.yen(r.each)}` : ''})</div>
      ${sv ? `<div class="ss-note">🐷 ${U.esc(sv)}</div>` : ''}
      <h2 class="sh-h2" style="margin-top:20px"><span class="sh-h2-icon">🧾</span>費用の内訳</h2>
      ${sections || '<p class="sh-muted">費用はまだありません</p>'}`;
  }

  function makeImage() {
    const sh = App.modules.shiori;
    sh.makePhoneImages([{ name: '精算', key: 'settle', html: sh.phoneHtml('精算', imageHtml(), 'おつかれさまでした') }], 'seisan');
  }

  function openSavings() {
    const s = st().savings;
    App.openForm({
      title: '2人の貯金',
      fields: [
        { key: 'split', label: '出し方', type: 'select', full: true, options: [{ value: 'half', label: '2人で半分ずつ' }, { value: 'custom', label: 'それぞれの額を入れる' }] },
        { key: 'amount', label: '貯金の合計(円)', type: 'number', full: true, placeholder: '例: 108000', showIf: (v) => v.split !== 'custom' },
        { key: 'me', label: `${name('me')}が出した額(円)`, type: 'number', showIf: (v) => v.split === 'custom' },
        { key: 'wife', label: `${name('wife')}が出した額(円)`, type: 'number', showIf: (v) => v.split === 'custom' },
        { key: 'receiver', label: '受け取った人', type: 'select', full: true, options: [{ value: '', label: 'まだ受け取っていない' }].concat(PEOPLE.map((p) => ({ value: p, label: name(p) }))), hint: '受け取った人は、相手が出した分をすでにもらったものとして精算します' },
      ],
      values: Object.assign({}, s),
      submitLabel: '保存',
      onSubmit: (v) => {
        st().savings = Object.assign(App.defaultSavings(), v);
        App.commit();
      },
      onDelete: (U.toNum(s.amount) || U.toNum(s.me) || U.toNum(s.wife)) ? () => {
        st().savings = App.defaultSavings();
        App.commit();
        U.toast('貯金の設定を消しました');
      } : null,
    });
  }

  function openEdit(id, section) {
    const found = st().extras.find((x) => x.id === id);
    const filterPayer = PAYERS.includes(App.ui.settlePayer) ? App.ui.settlePayer : '';
    App.openForm({
      title: found ? '追加費用を編集' : '追加費用を追加',
      fields: [
        { key: 'category', label: '区分', type: 'select', options: EXTRA_SECTIONS.map((s) => ({ value: s.key, label: `${s.icon} ${s.label}` })) },
        { key: 'day', label: '日にち', type: 'day', allowNone: true },
        { key: 'title', label: '内容', type: 'text', required: true, full: true, placeholder: (EXTRA_SECTIONS.find((s) => s.key === (found ? found.category : section)) || OTHER).ph },
        { key: 'amount', label: '金額(円)', type: 'number', required: true },
        { key: 'payer', label: '払った人', type: 'select', options: [{ value: '', label: '未設定' }].concat(PAYERS.map((p) => ({ value: p, label: payerLabel(p) }))), hint: '「各自」は合計にだけ入り、精算には含めません' },
        { key: 'share', label: '負担', type: 'select', options: SHARES.map((s) => ({ value: s, label: shareLabel(s) })), hint: '共通は2人で半分ずつ、個人はその人が全額負担します', showIf: (v) => v.payer !== 'each' },
        { key: 'memo', label: 'メモ', type: 'textarea', full: true },
      ],
      values: found || Object.assign({}, App.DEF.extra, { category: section || 'other', payer: filterPayer }),
      onSubmit: (v) => {
        if (found) Object.assign(found, v);
        else st().extras.push(Object.assign({}, App.DEF.extra, v, { id: U.uid() }));
        App.commit();
      },
      onDelete: found ? () => remove(found) : null,
    });
  }

  // ToDoページなどから追加費用の編集画面を開く
  M.edit = (id) => openEdit(id);

  function remove(x) {
    st().extras = st().extras.filter((e) => e !== x);
    App.commit();
    U.toast('削除しました');
  }

  const segBtns = (l, field, keys, label) => keys.map((k) =>
    `<button type="button" class="${l[field] === k ? 'on' : ''}" data-set="${field}" data-v="${k}" data-id="${l.id}" data-kind="${l.kind}" aria-pressed="${l[field] === k}">${U.esc(label(k))}</button>`).join('');

  function rowHtml(l) {
    const sec = SECTIONS.find((s) => s.key === l.section) || OTHER;
    const a = U.toNum(l.amount);
    const warn = !a ? '金額が入っていません' : !l.payer ? '払った人を選んでください' : '';
    return `
      <article class="card item-card settle-row${warn ? ' is-warn' : ''}">
        <div class="ic-head">
          <span class="chip ${l.kind === 'traced' ? 'chip-ai' : 'chip-kin'}">${l.kind === 'traced' ? sec.from : '追加費用'}</span>
          ${l.sub ? `<span class="ic-when">${U.esc(l.sub)}</span>` : ''}
        </div>
        <div class="settle-main">
          <div class="ic-title">${U.esc(l.title)}</div>
          <div class="settle-amount">${a ? U.yen(a) : '—'}</div>
        </div>
        ${warn ? `<div class="settle-warn">⚠ ${warn}</div>` : ''}
        <div class="settle-ctrl">
          <div class="settle-ctrl-row"><span class="settle-label">払った人</span><div class="seg seg-sm">${segBtns(l, 'payer', PAYERS, payerLabel)}</div></div>
          ${l.payer === 'each'
            ? '<div class="settle-ctrl-row"><span class="settle-label">負担</span><span class="settle-half">各自で支払い(精算には含めません)</span></div>'
            : `<div class="settle-ctrl-row"><span class="settle-label">負担</span><div class="seg seg-sm">${segBtns(l, 'share', SHARES, shareLabel)}</div>
            ${l.share === 'both' && a ? `<span class="settle-half">1人 ${U.yen(Math.round(a / 2))}</span>` : ''}</div>`}
        </div>
        ${l.memo ? `<div class="ic-memo">${App.memoHtml(l.memo, l.id)}</div>` : ''}
        <div class="ic-foot">
          <span class="spacer"></span>
          ${l.kind === 'traced'
            ? `<button type="button" class="btn btn-small" data-act="src-edit" data-mod="${l.mod}" data-id="${l.id}">✎ 金額などを直す</button>`
            : `<button type="button" class="btn btn-small" data-act="edit" data-id="${l.id}">✎ 編集</button>
               <button type="button" class="icon-btn danger" data-act="del" data-id="${l.id}" aria-label="削除">🗑</button>`}
        </div>
      </article>`;
  }

  // お土産欄の説明(実額が未入力のものは取り込んでいない)
  function souvenirNote() {
    const all = App.data.souvenirs.length;
    const skipped = App.data.souvenirs.filter((s) => !U.toNum(s.actual)).length;
    if (!all) return '<p class="note">お土産タブに登録したお土産のうち、「実際の金額」が入っているものをここに取り込みます。</p>';
    return `<p class="note">お土産タブで「実際の金額」が入っているものだけを取り込みます。負担は「だれのお土産」に合わせて最初に入ります。${skipped ? `(実際の金額が未入力の${skipped}件は入れていません)` : ''}</p>`;
  }

  M.render = (el) => {
    const all = M.lines();
    const r = M.calc(all);
    const ans = answer(r);
    const payerF = ['me', 'wife', 'each', 'none'].includes(App.ui.settlePayer) ? App.ui.settlePayer : 'all';
    const shareF = SHARES.includes(App.ui.settleShare) ? App.ui.settleShare : 'all';
    const shown = all.filter((l) =>
      (payerF === 'all' || (payerF === 'none' ? !l.payer : l.payer === payerF)) &&
      (shareF === 'all' || (l.payer !== 'each' && l.share === shareF)));
    const filtered = payerF !== 'all' || shareF !== 'all';
    const person = (p) => {
      const adj = Math.round(r.savings.adj[p]);
      const diff = Math.round(r.paid[p] - r.owe[p] + r.savings.adj[p]);
      return `
        <div class="settle-person">
          <div class="settle-person-name">👤 ${U.esc(name(p))}</div>
          <dl class="ic-dl">
            <div><dt>払った額</dt><dd>${U.yen(r.paid[p])}</dd></div>
            <div><dt>負担する額</dt><dd>${U.yen(Math.round(r.owe[p]))}</dd></div>
            ${adj ? `<div><dt>貯金の受け取り</dt><dd>${adj > 0 ? '+' : ''}${U.yen(adj)}</dd></div>` : ''}
            <div><dt>差額</dt><dd class="${diff < 0 ? 'sv-over' : ''}">${diff > 0 ? '+' : ''}${U.yen(diff)}</dd></div>
          </dl>
        </div>`;
    };
    const seg = (attr, cur, opts) => opts.map(([v, label]) =>
      `<button type="button" data-${attr}="${v}" class="${cur === v ? 'on' : ''}">${U.esc(label)}</button>`).join('');

    el.innerHTML = `
      <section class="card settle-result${st().done ? ' is-done' : ''}">
        <h2 class="card-title">💴 精算結果${st().done ? '<span class="chip chip-ok">✅ 精算済み</span>' : ''}</h2>
        <div class="settle-answer">
          <span class="settle-answer-text">${U.esc(ans.text)}</span>
          ${ans.amount ? `<span class="settle-answer-amount">${U.yen(ans.amount)}</span>` : ''}
        </div>
        <div class="settle-people">${person('me')}${person('wife')}</div>
        <p class="note" style="margin:10px 0 0">合計 ${U.yen(r.total)}(共通分 ${U.yen(r.byShare.both)} / ${U.esc(name('me'))}個人 ${U.yen(r.byShare.me)} / ${U.esc(name('wife'))}個人 ${U.yen(r.byShare.wife)}${r.each ? ` / 各自 ${U.yen(r.each)}` : ''})。1円未満は四捨五入。</p>
        ${r.each ? `<p class="note" style="margin:4px 0 0">👥 各自で払った分 ${U.yen(r.each)} は合計にだけ入れ、精算には含めていません。</p>` : ''}
        ${r.noPayer || r.noAmount ? `<p class="settle-warn" style="margin-top:8px">⚠ ${[r.noPayer ? `払った人が未設定の費用が${r.noPayer}件` : '', r.noAmount ? `金額が未入力の費用が${r.noAmount}件` : ''].filter(Boolean).join('、')}あります(計算に入っていません)</p>` : ''}
        <div class="ic-foot">
          <label class="check-big"><input type="checkbox" data-act="done"${st().done ? ' checked' : ''}>精算済み</label>
          <span class="spacer"></span>
          <button type="button" class="btn btn-small btn-ai" data-act="image">🖼 画像で送る</button>
          <button type="button" class="btn btn-small" data-act="share">📤 文章で送る</button>
        </div>
      </section>
      <section class="card settle-savings">
        <div class="settle-main">
          <h2 class="card-title" style="margin:0">🐷 2人の貯金</h2>
          ${r.savings.amount ? `<div class="settle-amount">${U.yen(r.savings.amount)}</div>` : ''}
        </div>
        <p class="note" style="margin:6px 0 0">${r.savings.amount ? U.esc(savingsText(r.savings)) : '旅行のために2人で貯めていたお金があれば設定してください。受け取った人の分を精算に反映します。'}</p>
        <div class="ic-foot"><span class="spacer"></span><button type="button" class="btn btn-small" data-act="savings">${r.savings.amount ? '✎ 貯金を編集' : '＋ 貯金を設定'}</button></div>
      </section>
      <div class="banner">💡 交通・宿泊・お土産(実際の金額)は各タブからそのまま取り込みます。追加でかかった費用は各欄の「＋」から追加してください。このページはしおりには載りません。</div>
      <div class="seg-row">
        <div class="seg" role="group" aria-label="払った人で絞り込み">
          ${seg('payer', payerF, [['all', '全員'], ['me', `${name('me')}が払った`], ['wife', `${name('wife')}が払った`], ['each', '各自'], ['none', '未設定']])}
        </div>
        <div class="seg" role="group" aria-label="負担で絞り込み">
          ${seg('share', shareF, [['all', 'すべて'], ['both', '共通分'], ['me', `${name('me')}個人`], ['wife', `${name('wife')}個人`]])}
        </div>
      </div>
      ${filtered ? `<p class="note">表示中の合計: ${U.yen(shown.reduce((s, l) => s + U.toNum(l.amount), 0))}(${shown.length}件)</p>` : ''}
      ${SECTIONS.map((sec) => {
        const ls = shown.filter((l) => l.section === sec.key);
        const sub = ls.reduce((s, l) => s + U.toNum(l.amount), 0);
        return `
          <h2 class="section-title">${sec.icon} ${sec.label} <span class="count">${ls.length}件・${U.yen(sub)}</span></h2>
          ${ls.length ? `<div class="list">${ls.map(rowHtml).join('')}</div>` : ''}
          ${sec.key === 'souvenir' ? souvenirNote() : ''}
          ${sec.add ? `<button type="button" class="btn btn-add" data-act="add" data-section="${sec.key}">${sec.add}</button>` : ''}`;
      }).join('')}`;
  };

  M.init = (el) => {
    el.addEventListener('click', async (e) => {
      const f = e.target.closest('[data-payer], [data-share]');
      if (f) {
        if (f.dataset.payer) App.ui.settlePayer = f.dataset.payer;
        if (f.dataset.share) App.ui.settleShare = f.dataset.share;
        App.saveUi();
        return App.render();
      }
      const s = e.target.closest('[data-set]');
      if (s) {
        const { id, kind, set, v } = s.dataset;
        const target = kind === 'traced'
          ? (st().traced[id] = st().traced[id] || { payer: '', share: defaultShare(id) })
          : st().extras.find((x) => x.id === id);
        if (!target) return;
        target[set] = v;
        return App.commit();
      }
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'add') openEdit(null, b.dataset.section);
      if (act === 'savings') openSavings();
      if (act === 'image') makeImage();
      if (act === 'edit') openEdit(b.dataset.id);
      if (act === 'src-edit') App.modules[b.dataset.mod].edit(b.dataset.id);
      if (act === 'del') {
        const x = st().extras.find((e2) => e2.id === b.dataset.id);
        if (x && confirm(`「${x.title}」を削除しますか?`)) remove(x);
      }
      if (act === 'share') {
        const text = M.summaryText();
        try {
          if (navigator.share) {
            await navigator.share({ text });
          } else {
            await navigator.clipboard.writeText(text);
            U.toast('精算結果をコピーしました。LINEなどに貼り付けてください');
          }
        } catch (err) {
          if (err.name !== 'AbortError') App.openViewer('精算結果', `<p class="note">下の文章をコピーして送ってください。</p><pre class="settle-text">${U.esc(text)}</pre>`);
        }
      }
    });
    el.addEventListener('change', (e) => {
      if (e.target.dataset.act !== 'done') return;
      st().done = e.target.checked;
      App.commit();
    });
  };

  App.modules = App.modules || {};
  App.modules.settle = M;
})(window.App);
