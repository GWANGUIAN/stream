/** 구글 태그 매니저(GTM) 컨테이너 ID. */
const GTM_ID = 'GTM-NLJCLVZB'

const GTM_SCRIPT = `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','${GTM_ID}');`

/** 앱 루트 레이아웃의 <head>에 한 번만 렌더링하는 GTM 로더 스크립트. */
export function GoogleTagManagerScript() {
  return <script dangerouslySetInnerHTML={{ __html: GTM_SCRIPT }} />
}

/** <body> 시작 직후에 렌더링하는 GTM noscript 폴백. */
export function GoogleTagManagerNoscript() {
  return (
    <noscript>
      <iframe
        src={`https://www.googletagmanager.com/ns.html?id=${GTM_ID}`}
        height="0"
        width="0"
        style={{ display: 'none', visibility: 'hidden' }}
        title="gtm"
      />
    </noscript>
  )
}
