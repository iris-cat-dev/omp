const en = {
  confirm: "Run this installer?",
  blocked: "This file type cannot be opened from chat.",
  redirected: "This path points to a different location. Chat won’t open redirected paths.",
  failed: "Windows could not open this file or folder.",
  invalid: "This is not a supported local Windows path.",
  missing: "This file or folder was moved or removed.",
  changed: "This file or folder changed. Click the chat link again to review it.",
  run: "Run installer",
  reveal: "Show in File Explorer",
  copy: "Copy path",
  cancel: "Cancel",
};

export type WindowsChatPathCopy = typeof en;

// Keep security-sensitive dialog text in the main process. The renderer selects only the locale.
const copyByLocale: Record<string, WindowsChatPathCopy> = {
  en,
  "zh-CN": {
    confirm: "要运行此安装程序吗？",
    blocked: "聊天无法直接打开此类型的文件。",
    redirected: "此路径指向其他位置，聊天不会打开重定向的路径。",
    failed: "Windows 无法打开此文件或文件夹。",
    invalid: "这不是受支持的 Windows 本机路径。",
    missing: "此文件或文件夹已移动或删除。",
    changed: "此文件或文件夹已发生变化。请重新点击聊天链接进行确认。",
    run: "运行安装程序",
    reveal: "在资源管理器中显示",
    copy: "复制路径",
    cancel: "取消",
  },
  ja: {
    confirm: "このインストーラーを実行しますか？",
    blocked: "この種類のファイルはチャットから開けません。",
    redirected:
      "このパスは別の場所を指しています。チャットではリダイレクトされたパスを開きません。",
    failed: "Windows でこのファイルまたはフォルダーを開けませんでした。",
    invalid: "この Windows ローカルパスはサポートされていません。",
    missing: "このファイルまたはフォルダーは移動または削除されました。",
    changed:
      "ファイルまたはフォルダーが変更されました。チャットのリンクをもう一度クリックして確認してください。",
    run: "インストーラーを実行",
    reveal: "エクスプローラーで表示",
    copy: "パスをコピー",
    cancel: "キャンセル",
  },
  ko: {
    confirm: "이 설치 프로그램을 실행할까요?",
    blocked: "이 파일 유형은 채팅에서 열 수 없습니다.",
    redirected: "이 경로는 다른 위치를 가리킵니다. 채팅에서는 리디렉션된 경로를 열지 않습니다.",
    failed: "Windows에서 이 파일 또는 폴더를 열 수 없습니다.",
    invalid: "지원되는 Windows 로컬 경로가 아닙니다.",
    missing: "이 파일 또는 폴더가 이동되었거나 삭제되었습니다.",
    changed: "파일 또는 폴더가 변경되었습니다. 채팅 링크를 다시 클릭하여 확인하세요.",
    run: "설치 프로그램 실행",
    reveal: "파일 탐색기에서 표시",
    copy: "경로 복사",
    cancel: "취소",
  },
  fr: {
    confirm: "Exécuter ce programme d’installation ?",
    blocked: "Ce type de fichier ne peut pas être ouvert depuis la discussion.",
    redirected:
      "Ce chemin pointe vers un autre emplacement. La discussion n’ouvre pas les chemins redirigés.",
    failed: "Windows n’a pas pu ouvrir ce fichier ou ce dossier.",
    invalid: "Ce chemin local Windows n’est pas pris en charge.",
    missing: "Ce fichier ou ce dossier a été déplacé ou supprimé.",
    changed:
      "Ce fichier ou ce dossier a changé. Cliquez à nouveau sur le lien dans la discussion pour le vérifier.",
    run: "Exécuter le programme d’installation",
    reveal: "Afficher dans l’Explorateur de fichiers",
    copy: "Copier le chemin",
    cancel: "Annuler",
  },
  es: {
    confirm: "¿Ejecutar este instalador?",
    blocked: "Este tipo de archivo no se puede abrir desde el chat.",
    redirected: "Esta ruta apunta a otra ubicación. El chat no abre rutas redirigidas.",
    failed: "Windows no pudo abrir este archivo o carpeta.",
    invalid: "Esta ruta local de Windows no es compatible.",
    missing: "Este archivo o carpeta se ha movido o eliminado.",
    changed:
      "Este archivo o carpeta ha cambiado. Vuelve a hacer clic en el enlace del chat para revisarlo.",
    run: "Ejecutar instalador",
    reveal: "Mostrar en el Explorador de archivos",
    copy: "Copiar ruta",
    cancel: "Cancelar",
  },
  "pt-BR": {
    confirm: "Executar este instalador?",
    blocked: "Não é possível abrir esse tipo de arquivo pelo chat.",
    redirected: "Este caminho aponta para outro local. O chat não abre caminhos redirecionados.",
    failed: "O Windows não conseguiu abrir este arquivo ou pasta.",
    invalid: "Este caminho local do Windows não é compatível.",
    missing: "Este arquivo ou pasta foi movido ou removido.",
    changed: "Este arquivo ou pasta foi alterado. Clique novamente no link do chat para conferir.",
    run: "Executar instalador",
    reveal: "Mostrar no Explorador de Arquivos",
    copy: "Copiar caminho",
    cancel: "Cancelar",
  },
  ru: {
    confirm: "Запустить эту программу установки?",
    blocked: "Этот тип файлов нельзя открыть из чата.",
    redirected:
      "Этот путь указывает на другое расположение. Чат не открывает перенаправленные пути.",
    failed: "Windows не удалось открыть этот файл или папку.",
    invalid: "Этот локальный путь Windows не поддерживается.",
    missing: "Этот файл или папка были перемещены или удалены.",
    changed: "Файл или папка изменились. Нажмите ссылку в чате ещё раз, чтобы проверить их.",
    run: "Запустить установщик",
    reveal: "Показать в Проводнике",
    copy: "Скопировать путь",
    cancel: "Отмена",
  },
  ar: {
    confirm: "هل تريد تشغيل برنامج التثبيت هذا؟",
    blocked: "لا يمكن فتح هذا النوع من الملفات من المحادثة.",
    redirected: "يشير هذا المسار إلى موقع آخر. لا تفتح المحادثة المسارات المعاد توجيهها.",
    failed: "تعذّر على Windows فتح هذا الملف أو المجلد.",
    invalid: "مسار Windows المحلي هذا غير مدعوم.",
    missing: "تم نقل هذا الملف أو المجلد أو إزالته.",
    changed: "تغيّر هذا الملف أو المجلد. انقر على رابط المحادثة مرة أخرى لمراجعته.",
    run: "تشغيل برنامج التثبيت",
    reveal: "إظهار في مستكشف الملفات",
    copy: "نسخ المسار",
    cancel: "إلغاء",
  },
};

export function getWindowsChatPathCopy(locale: unknown) {
  return typeof locale === "string" && Object.hasOwn(copyByLocale, locale)
    ? copyByLocale[locale]!
    : en;
}
