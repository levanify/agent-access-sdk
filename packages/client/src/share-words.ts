/** The words of the share dialog. The English ones are also the names of the others. */
const LANGUAGES = ["de", "fr", "es", "ja", "zh"] as const;
type Others = readonly [de: string, fr: string, es: string, ja: string, zh: string];

const WORDS = {
  Share: ["Teilen", "Partager", "Compartir", "共有", "共享"],
  "Loading…": ["Lädt …", "Chargement…", "Cargando…", "読み込み中…", "正在加载…"],
  "This did not work. Check your connection and try again.": [
    "Das hat nicht geklappt. Prüfe deine Verbindung und versuche es noch einmal.",
    "Cela n’a pas marché. Vérifiez votre connexion et réessayez.",
    "No ha funcionado. Comprueba tu conexión y vuelve a intentarlo.",
    "うまくいきませんでした。接続を確認して、もう一度お試しください。",
    "操作未成功。请检查网络连接后重试。",
  ],
  Cancel: ["Abbrechen", "Annuler", "Cancelar", "キャンセル", "取消"],
  Close: ["Schließen", "Fermer", "Cerrar", "閉じる", "关闭"],
  "Share with {name}?": [
    "Mit {name} teilen?",
    "Partager avec {name} ?",
    "¿Compartir con {name}?",
    "{name} と共有しますか？",
    "要与 {name} 共享吗？",
  ],
  "Share “{name}”": [
    "„{name}“ teilen",
    "Partager « {name} »",
    "Compartir «{name}»",
    "「{name}」を共有",
    "共享“{name}”",
  ],
  "Add people": [
    "Personen hinzufügen",
    "Ajouter des personnes",
    "Añadir personas",
    "ユーザーを追加",
    "添加人员",
  ],
  "A name, a group, or the email address of somebody outside.": [
    "Ein Name, eine Gruppe oder die E-Mail-Adresse von jemandem außerhalb.",
    "Un nom, un groupe ou l’adresse e-mail d’une personne extérieure.",
    "Un nombre, un grupo o el correo de alguien de fuera.",
    "名前、グループ、または組織外の人のメールアドレス。",
    "姓名、群组，或组织外人员的电子邮件地址。",
  ],
  Found: ["Gefunden", "Résultats", "Resultados", "検索結果", "搜索结果"],
  Add: ["Hinzufügen", "Ajouter", "Añadir", "追加", "添加"],
  "Pick somebody from the list, or type a full email address.": [
    "Wähle jemanden aus der Liste oder gib eine vollständige E-Mail-Adresse ein.",
    "Choisissez quelqu’un dans la liste ou saisissez une adresse e-mail complète.",
    "Elige a alguien de la lista o escribe un correo completo.",
    "一覧から選ぶか、メールアドレスをすべて入力してください。",
    "请从列表中选择，或输入完整的电子邮件地址。",
  ],
  "People with access": [
    "Personen mit Zugriff",
    "Personnes ayant accès",
    "Personas con acceso",
    "アクセスできるユーザー",
    "有访问权限的人员",
  ],
  "Nobody yet.": [
    "Noch niemand.",
    "Personne pour l’instant.",
    "Nadie todavía.",
    "まだいません。",
    "暂无人员。",
  ],
  "Wider access": [
    "Zugriff für alle",
    "Accès élargi",
    "Acceso más amplio",
    "全体のアクセス",
    "更大范围的访问",
  ],
  "Everyone in {name}": [
    "Alle in {name}",
    "Tout le monde dans {name}",
    "Todos en {name}",
    "{name} の全員",
    "{name} 中的所有人",
  ],
  "Everyone on the internet": [
    "Alle im Internet",
    "Tout le monde sur Internet",
    "Todos en internet",
    "インターネット上の全員",
    "互联网上的所有人",
  ],
  "Without signing in": [
    "Ohne Anmeldung",
    "Sans se connecter",
    "Sin iniciar sesión",
    "ログイン不要",
    "无需登录",
  ],
  "Not allowed any more": [
    "Nicht mehr erlaubt",
    "Plus autorisé",
    "Ya no está permitido",
    "許可されなくなりました",
    "已不再允许",
  ],
  "Invited. Add the address again for a new link.": [
    "Eingeladen. Für einen neuen Link die Adresse noch einmal hinzufügen.",
    "Invitation envoyée. Ajoutez de nouveau l’adresse pour obtenir un nouveau lien.",
    "Invitación enviada. Añade la dirección otra vez para obtener un enlace nuevo.",
    "招待済み。新しいリンクが必要な場合は、もう一度アドレスを追加してください。",
    "已邀请。再次添加该地址可获取新链接。",
  ],
  "No access": ["Kein Zugriff", "Aucun accès", "Sin acceso", "アクセスなし", "无访问权限"],
  Remove: ["Entfernen", "Retirer", "Quitar", "削除", "移除"],
  "Can view": ["Kann ansehen", "Peut voir", "Puede ver", "閲覧可", "可查看"],
  "Can comment": ["Kann kommentieren", "Peut commenter", "Puede comentar", "コメント可", "可评论"],
  "Can edit": ["Kann bearbeiten", "Peut modifier", "Puede editar", "編集可", "可编辑"],
  Owner: ["Eigentümer", "Propriétaire", "Propietario", "オーナー", "所有者"],
  "What {name} can do": [
    "Was {name} tun kann",
    "Ce que {name} peut faire",
    "Qué puede hacer {name}",
    "{name} の権限",
    "{name} 的权限",
  ],
  "What they can do": [
    "Was die Person tun kann",
    "Ce que la personne peut faire",
    "Qué puede hacer esta persona",
    "この人の権限",
    "此人的权限",
  ],
  "Link for them": [
    "Link für die Person",
    "Lien pour cette personne",
    "Enlace para esta persona",
    "この人用のリンク",
    "供此人使用的链接",
  ],
  Copy: ["Kopieren", "Copier", "Copiar", "コピー", "复制"],
  Copied: ["Kopiert", "Copié", "Copiado", "コピーしました", "已复制"],
  Selected: ["Ausgewählt", "Sélectionné", "Seleccionado", "選択しました", "已选中"],
  "We emailed this link to {name}. It works once, and only for them.": [
    "Wir haben diesen Link an {name} gemailt. Er funktioniert einmal und nur für diese Person.",
    "Nous avons envoyé ce lien à {name} par e-mail. Il marche une seule fois, et seulement pour cette personne.",
    "Hemos enviado este enlace por correo a {name}. Funciona una vez y solo para esa persona.",
    "このリンクを {name} にメールで送りました。使えるのは本人だけで、一度だけです。",
    "已将此链接通过电子邮件发送给 {name}。链接仅限本人使用一次。",
  ],
  "Send this link to {name}. It works once, and only for them.": [
    "Schicke diesen Link an {name}. Er funktioniert einmal und nur für diese Person.",
    "Envoyez ce lien à {name}. Il marche une seule fois, et seulement pour cette personne.",
    "Envía este enlace a {name}. Funciona una vez y solo para esa persona.",
    "このリンクを {name} に送ってください。使えるのは本人だけで、一度だけです。",
    "请将此链接发送给 {name}。链接仅限本人使用一次。",
  ],
} satisfies Record<string, Others>;

export type Words = keyof typeof WORDS;
/** `language` is a tag such as `de-CH`. English for one that is not here. */
export function say(language: string, words: Words, name = ""): string {
  const at = LANGUAGES.indexOf(language.toLowerCase().split("-")[0] as "de");
  return (WORDS[words][at] ?? words).replace("{name}", () => name);
}
