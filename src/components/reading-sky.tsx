import { memo, useId } from "react";

// 纯矢量的公共底图。准备页无需请求作品封面，也能在离线和内容门禁下渲染。
const stars = Array.from({length: 106},(_,i)=>{
  const x = (i*139.7+Math.sin(i)*200+300)%1440, y= (i*i*7.7+41)%364;
  return `M${Math.round(x)} ${Math.round(y)}h.1`;
}).join("");
const ripples = Array.from({length:61},(_,i)=>{
  const d = i*2.85;
  const x=1020+Math.sin(i*14)*(.7*d+13), w=3+(i*17%31);
  return `M${Math.round(x-w/2)} ${Math.round(535+d)}h${w}`;
}).join("");

export const ReadingSky = memo(function ReadingSky(){
  const key="coast"+useId().replace(/[^a-z0-9]/gi,"");
  const paint=(id:string)=>`url(#${key+id})`;
  return <svg className="reading-sky" viewBox="0 0 1440 810" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={key+"sky"} x2="0" y2="1">
        <stop stopColor="#172750"/><stop offset=".28" stopColor="#52609c"/><stop offset=".48" stopColor="#b984ab"/>
        <stop offset=".61" stopColor="#fdab89"/><stop offset=".69" stopColor="#ffdf9d"/>
      </linearGradient>
      <radialGradient id={key+"haze"}><stop stopColor="#ffeda4"/><stop offset=".26" stopColor="#ffb578" stopOpacity=".87"/><stop offset="1" stopColor="#fc9c80" stopOpacity="0"/></radialGradient>
      <linearGradient id={key+"sea"} x2="0" y2="1">
        <stop stopColor="#d99197"/><stop offset=".16" stopColor="#9d7eaa"/><stop offset=".5" stopColor="#515b8f"/><stop offset="1" stopColor="#202e5e"/>
      </linearGradient>
      <linearGradient id={key+"ray"} x2="0" y2="1"><stop stopColor="#ffecae"/><stop offset="1" stopColor="#ffb292" stopOpacity="0"/></linearGradient>
      <path id={key+"fir"} d="M0 0l-6 23 3-1-9 22 6-2-12 26 8-3-11 23 16-5-1 13h10L4 83l17 5-10-21 5 2-10-26 7 3-10-23 4 2Z"/>
    </defs>
    <rect width="1440" height="810" fill={paint("sky")}/>
    <path d={stars} stroke="#fffcf2" strokeOpacity=".7" strokeLinecap="round" strokeWidth="2.2"/>
    <g fill="#fffcf2"><path d="M869 137l1 6 6 1-6 1-1 6-1-6-6-1 6-1zM1319 226l1 4 5 1-5 1-1 5-1-5-5-1 5-1Z"/><path opacity=".62" d="M1044 151l145-72-139 72-14 4z"/></g>
    <ellipse cx="1020" cy="455" rx="385" ry="313" fill={paint("haze")}/>
    <g fill="#ffcebd" opacity=".45">
      <path d="M438 285l144-13 38-9 98 2 71-4 98 9-140 3-31 5-120 1zM797 296l142-9-30 5zM1440 173l-88 10-29-2-117 19 129-5 42-8 63 1z"/>
      <path d="M1112 350l119-20 54-3 40-11 115-2v28l-136-4-37 5zM881 417l-129-24-21 1-83-10-95 1 167 19z"/>
    </g>
    <circle cx="1020" cy="429" r="62" fill="#fff4cb"/>
    <path fill="#ffdeb2" opacity=".8" d="M951 443l171-7 33 3-57 4zM830 401l123-5 41 3z"/>
    <g stroke="#493957" fill="none" strokeWidth="2.2" strokeLinecap="round">
      <path d="M1083 316q9 0 14 6 3-9 14-13M1126 297q6-1 9 4 3-7 9-8M1118 331q5-1 9 3 2-6 9-7"/>
    </g>
    <path d="M0 406L507 289 621 349 658 343 745 398 766 401 824 434 868 431 926 461 964 464 1010 489 1070 481 1140 440 1192 436 1282 386 1311 391 1440 322V554H0Z" fill="#926186"/>
    <path d="M0 335L441 278 524 302 632 391 675 382 711 411 739 412 821 463 912 479 958 504 1026 514 1136 472 1196 465 1321 407 1440 395V558H0Z" fill="#60517d"/>
    <path fill="#393e69" d="M0 390L542 365 598 401 654 414 696 444 761 456 800 490 871 503 934 533 0 544ZM1072 534l66-26 46-26 95-7 161-68v135z"/>
    <path fill={paint("sea")} d="M0 532h1440v278H0z"/>
    <path d="M994 532l-85 217 166 17-32-234z" fill={paint("ray")} opacity=".35"/>
    <path d={ripples} stroke={paint("ray")} strokeWidth="2.6" strokeLinecap="round"/>
    <path stroke="#ffd0b4" opacity=".52" strokeWidth="2" d="M727 578h147m-34-20h125m-98 52h90m-13-19h59m-207 37h106m176-77h104m-98 44h121m-16 33h94m-232-19h40m-130 45h130m-232 23h105"/>
    <path fill="#252e52" d="M0 410l614 48 105 85 88 10 68 28H0zM1111 570l45-25 45-12 30-33 62-16 32 7 115-49v135z"/>
    <g transform="translate(1224 388)">
      <path d="M-14 122l8-92h16l11 85-10 13z" fill="#ffd2ad"/>
      <path d="M0 123l2-95h9l9 89zM-13 33h29v-4h-29ZM-11 13L1 2l13 11zM0 2V-8h2V3" fill="#3a375c"/>
      <path fill="#fef4ae" d="M-7 14H11V29H-7z"/><circle cx="1" cy="22" r="39" fill={paint("haze")}/>
      <path stroke="#3a375c" strokeWidth="3" d="M-8 13v17m19-17v17m-12-17v17m-5 23v8m0 17v10"/>
      <path fill="#f16e5a" d="M-10 76l1-15h23l2 15z"/><path fill="#403758" d="M16 103l16-13h32l16 13v12H16z"/>
      <path fill="#ffcd8f" d="M24 104h6v7h-6zm14 0h6v7h-6z"/>
    </g>
    <g fill="#192542">
      {[1340,1372,1400,1430].map((x,i)=><use key={x} href={"#"+key+"fir"} transform={`translate(${x} ${431-i*25}) scale(${.8+i*.21})`}/>)}
      <path d="M1440 507l-91 73-74 6-74 33-42 3-54 16 335 2z"/>
    </g>
    <g fill="#101b33">
      <path d="M0 515l624 60 126 70 47 7 115 72 143 43 44-33 95-31 120-50 126-56v213H0z"/>
      {[705,750,811,860,1190,1220,1270,1306,1344,1363,1412,1440].map((x,i)=>{
        const s=[1.95,1.1,1.35,.76,.64,1.1,.75,1.24,1.93,1.45,2.2,3.1][i];
        const y=x<900?x*.67+131:1180-x*.39;
        return <use key={x} href={"#"+key+"fir"} transform={`translate(${x} ${Math.round(y-s*82)}) scale(${s})`}/>;
      })}
    </g>
  </svg>
});
