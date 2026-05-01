/* Teatro: orquestrador — suporta vídeo único por timeline e modo legado por arquivo */

(function () {
  "use strict";

  const DATA_URL = "config.json";
  const SEGMENT_TOLERANCE_SEC = 0.04;
  const LOOP_GUARD_SEC = 0.5;
  const LOOP_RESTART_OFFSET_SEC = 0.001;

  let cenas = [];
  let indice = 0;
  let opLoadGen = 0;
  let topIdx = 0;
  let cenaInicialPronta = false;
  let videoMaster = "";
  let videoMasterSources = null;
  let videoMasterDefault = "360";
  let videoMasterSelecionado = "360";
  let usaTimelineMaster = false;
  let autoAdvancePending = false;
  let unlockAudioHandlersAttached = false;
  let houveInteracaoUsuario = false;
  let touchStartPoint = null;
  let preloadMidiaOffline = false;
  const offlineMediaMap = new Map();

  const audioAmbiente = document.getElementById("audio-ambiente");
  const elPainel = document.getElementById("painel");
  const elTabelaCenas = document.getElementById("tabelaCenas");
  const elTabelaCenasConteudo = document.getElementById("tabelaCenasConteudo");
  const elBtnImprimirCenas = document.getElementById("btnImprimirCenas");
  const elBtnApresentacao = document.getElementById("btnApresentacao");
  const elSliderVolumeFundo = document.getElementById("sliderVolumeFundo");
  const elSelectResolucaoVideoMaster = document.getElementById("selectResolucaoVideoMaster");
  const elIndicadorSlideDiscreto = document.getElementById("indicadorSlideDiscreto");
  const videos = [document.getElementById("v0"), document.getElementById("v1")].filter(Boolean);
  const vFundo = document.getElementById("vFundo");
  const paramsUrl = new URLSearchParams(window.location.search || "");
  const modoProjetor = paramsUrl.get("modo") === "projetor";
  const canalApresentacao = typeof BroadcastChannel === "function" ? new BroadcastChannel("teatro-apresentacao") : null;
  let rafMirarFundo = null;
  let timerSyncProjetor = null;

  function $(id) {
    return document.getElementById(id);
  }

  function getActive() {
    return videos[topIdx];
  }

  function getInactive() {
    return videos[1 - topIdx];
  }

  function atualizarMuteVideos() {
    videos.forEach(function (v) {
      if (!v) return;
      v.muted = true;
    });
    if (modoProjetor) return;
    if (!houveInteracaoUsuario) return;
    const ativo = getActive();
    if (ativo) ativo.muted = false;
  }

  function registrarInteracaoUsuario() {
    if (houveInteracaoUsuario) return;
    houveInteracaoUsuario = true;
    atualizarMuteVideos();
  }

  /** Evita processar fim de segmento enquanto indice já mudou mas o vídeo ativo ainda é da cena anterior. */
  function segmentoVideoCombinaComIndice(video) {
    if (!usaTimelineMaster || !video) return true;
    const c = cenas[indice];
    if (!c || !c.hasSegment || c.start == null || !isFiniteNumber(c.start)) return true;
    const vs = video.__segmentStart;
    if (!isFiniteNumber(vs)) return true;
    return Math.abs(vs - c.start) < 0.12;
  }

  function agendarMirarVideoFundo() {
    if (!vFundo) return;
    if (rafMirarFundo != null) return;
    rafMirarFundo = requestAnimationFrame(function () {
      rafMirarFundo = null;
      mirarVideoFundo();
    });
  }

  function ajustarDimensaoDoPalco() {
    const stage = $("telaoStage");
    if (!stage) return;
    var w = 0;
    var h = 0;
    const lerMetadados = function (v) {
      if (v && v.videoWidth > 0 && v.videoHeight > 0) {
        w = v.videoWidth;
        h = v.videoHeight;
        return true;
      }
      return false;
    };
    if (!lerMetadados(getActive())) {
      if (!lerMetadados(getInactive())) return;
    }
    const r = w / h;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    var bw;
    var bh;
    if (vw / vh > r) {
      bh = vh;
      bw = bh * r;
    } else {
      bw = vw;
      bh = bw / r;
    }
    stage.style.width = String(Math.round(bw)) + "px";
    stage.style.height = String(Math.round(bh)) + "px";
  }

  function mirarVideoFundo() {
    if (!vFundo) return;
    const a = getActive();
    if (!a) return;
    const ref = (a.currentSrc || a.src || a.getAttribute("data-master-src") || "").trim();
    if (!ref) return;
    vFundo.muted = true;
    const chaveA = a.currentSrc || a.src || ref;
    const atual = vFundo.getAttribute("data-mirror-key");
    if (atual !== chaveA) {
      vFundo.setAttribute("data-mirror-key", chaveA);
      vFundo.src = a.src || a.currentSrc || ref;
      vFundo.load();
      const aoPronto = function () {
        vFundo.removeEventListener("canplay", aoPronto);
        try {
          vFundo.currentTime = a.currentTime;
        } catch (e) {}
        if (a.paused) {
          vFundo.pause();
        } else {
          const p = vFundo.play();
          if (p && p.catch) p.catch(function () {});
        }
      };
      vFundo.addEventListener("canplay", aoPronto, { once: true });
      return;
    }
    if (Math.abs((vFundo.currentTime || 0) - (a.currentTime || 0)) > 0.2) {
      try {
        vFundo.currentTime = a.currentTime;
      } catch (e) {}
    }
    if (a.paused) {
      vFundo.pause();
    } else {
      const p = vFundo.play();
      if (p && p.catch) p.catch(function () {});
    }
  }

  function setStackOrder() {
    const a = getActive();
    const b = getInactive();
    if (!a || !b) return;
    a.classList.add("telao-vid--top");
    a.classList.remove("telao-vid--bottom");
    b.classList.add("telao-vid--bottom");
    b.classList.remove("telao-vid--top");
    atualizarMuteVideos();
  }

  function toNumberOrNaN(v) {
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "") return Number(v);
    return NaN;
  }

  function isFiniteNumber(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function normalizarRoteiro(roteiro) {
    if (Array.isArray(roteiro)) {
      return roteiro
        .map(function (item) {
          return item == null ? "" : String(item).trim();
        })
        .filter(function (item) {
          return item.length > 0;
        });
    }
    if (roteiro == null) return [];
    const texto = String(roteiro).trim();
    return texto ? [texto] : [];
  }

  function normalizarCena(c, idx, proxCena) {
    const inicio = toNumberOrNaN(c.start != null ? c.start : c.inicio);
    const fimInformado = toNumberOrNaN(c.end != null ? c.end : c.fim);
    const proxInicio = proxCena ? toNumberOrNaN(proxCena.start != null ? proxCena.start : proxCena.inicio) : NaN;
    let fim = fimInformado;
    if (!Number.isFinite(fim) && Number.isFinite(inicio) && Number.isFinite(proxInicio) && proxInicio > inicio) {
      fim = proxInicio;
    }
    const hasSegmentComFim = Number.isFinite(inicio) && Number.isFinite(fim) && fim > inicio;
    const hasSegmentSemFim = Number.isFinite(inicio) && !Number.isFinite(fim);
    const hasSegment = hasSegmentComFim || hasSegmentSemFim;
    const loop = c.loop != null ? Boolean(c.loop) : Boolean(c.isIdle);
    const idAuto = idx + 1;
    const idFinal = c && c.id != null && c.id !== "" ? c.id : idAuto;
    const roteiroArray = normalizarRoteiro(c.roteiro);
    return Object.assign({}, c, {
      id: idFinal,
      start: hasSegment ? inicio : null,
      end: hasSegmentComFim ? fim : null,
      loop: loop,
      roteiro: roteiroArray,
      hasSegment: hasSegment,
    });
  }

  function setPainel() {
    const c = cenas[indice];
    if (!c) return;
    $("indiceAtual").textContent = String(indice + 1);
    $("totalCenas").textContent = cenas.length;
    if ($("indiceAtualDiscreto")) $("indiceAtualDiscreto").textContent = String(indice + 1);
    if ($("totalCenasDiscreto")) $("totalCenasDiscreto").textContent = String(cenas.length);
    $("boxAudio").textContent = c.cenaAudio || c.audio || "—";
    if ($("boxLoopAtual")) {
      $("boxLoopAtual").textContent = c.loop ? "Looping: sim" : "Looping: nao";
    }
    if ($("boxRoteiro")) {
      const falas = Array.isArray(c.roteiro) ? c.roteiro : normalizarRoteiro(c.roteiro);
      if (!falas.length) {
        $("boxRoteiro").textContent = "—";
      } else {
        $("boxRoteiro").innerHTML = falas
          .map(function (fala) {
            return "<div>" + formatarLinhaRoteiroHtml(fala) + "</div>";
          })
          .join("");
      }
    }
    const prox = cenas[indice + 1];
    if ($("boxProximaCena")) {
      $("boxProximaCena").textContent = prox ? prox.cenaAudio || prox.audio || "—" : "—";
    }
    if ($("boxLoopProxima")) {
      $("boxLoopProxima").textContent = prox ? (prox.loop ? "Looping: sim" : "Looping: nao") : "Looping: —";
    }
  }

  function isPainelOculto() {
    return !elPainel || elPainel.classList.contains("painel--oculto");
  }

  function isTabelaVisivel() {
    return Boolean(elTabelaCenas && !elTabelaCenas.classList.contains("tabela-cenas--oculta"));
  }

  function isIndicadorDiscretoVisivel() {
    return Boolean(elIndicadorSlideDiscreto && !elIndicadorSlideDiscreto.classList.contains("indicador-slide-discreto--oculto"));
  }

  function mostrarPainel() {
    if (!elPainel) return;
    elPainel.classList.remove("painel--oculto");
    elPainel.removeAttribute("aria-hidden");
  }

  function ocultarPainel() {
    if (!elPainel) return;
    elPainel.classList.add("painel--oculto");
    elPainel.setAttribute("aria-hidden", "true");
  }

  function mostrarIndicadorDiscreto() {
    if (!elIndicadorSlideDiscreto) return;
    elIndicadorSlideDiscreto.classList.remove("indicador-slide-discreto--oculto");
    elIndicadorSlideDiscreto.removeAttribute("aria-hidden");
  }

  function ocultarIndicadorDiscreto() {
    if (!elIndicadorSlideDiscreto) return;
    elIndicadorSlideDiscreto.classList.add("indicador-slide-discreto--oculto");
    elIndicadorSlideDiscreto.setAttribute("aria-hidden", "true");
  }

  function escaparHtml(valor) {
    return String(valor)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatarLinhaRoteiroHtml(fala) {
    const texto = fala == null ? "" : String(fala);
    const idx = texto.indexOf(":");
    if (idx <= 0) return escaparHtml(texto);
    const prefixo = texto.slice(0, idx).trim();
    const sufixo = texto.slice(idx + 1);
    if (!prefixo) return escaparHtml(texto);
    return "<strong>" + escaparHtml(prefixo) + "</strong>:" + escaparHtml(sufixo);
  }

  function renderTabelaCenas() {
    if (!elTabelaCenasConteudo) return;
    if (!cenas.length) {
      elTabelaCenasConteudo.innerHTML = "";
      return;
    }
    const cards = cenas
      .map(function (c, idx) {
        const numeroSlide = idx + 1;
        const tituloCena = c.cenaAudio || c.audio || "Sem título";
        const itensRoteiro = Array.isArray(c.roteiro) ? c.roteiro : normalizarRoteiro(c.roteiro);
        const roteiroHtml = itensRoteiro.length
          ? itensRoteiro
              .map(function (item) {
                return "<div class=\"detalhe-cena__roteiro-item\">" + formatarLinhaRoteiroHtml(item) + "</div>";
              })
              .join("")
          : "<div class=\"detalhe-cena__roteiro-item detalhe-cena__roteiro-item--vazio\">—</div>";
        return (
          "<article class=\"detalhe-cena\" aria-label=\"Slide " +
          String(numeroSlide) +
          "\">" +
          "<div class=\"detalhe-cena__numero\">Slide " +
          String(numeroSlide) +
          "</div>" +
          "<h3 class=\"detalhe-cena__titulo\">" +
          escaparHtml(tituloCena) +
          "</h3>" +
          "<div class=\"detalhe-cena__roteiro\">" +
          roteiroHtml +
          "</div>" +
          "</article>"
        );
      })
      .join("");
    elTabelaCenasConteudo.innerHTML = cards;
  }

  function mostrarTabelaCenas() {
    if (!elTabelaCenas) return;
    renderTabelaCenas();
    elTabelaCenas.classList.remove("tabela-cenas--oculta");
    elTabelaCenas.removeAttribute("aria-hidden");
  }

  function ocultarTabelaCenas() {
    if (!elTabelaCenas) return;
    elTabelaCenas.classList.add("tabela-cenas--oculta");
    elTabelaCenas.setAttribute("aria-hidden", "true");
  }

  function imprimirDetalheCenas() {
    if (!elTabelaCenas) return;
    renderTabelaCenas();
    const estavaOculta = elTabelaCenas.classList.contains("tabela-cenas--oculta");
    if (estavaOculta) {
      elTabelaCenas.classList.remove("tabela-cenas--oculta");
      elTabelaCenas.removeAttribute("aria-hidden");
    }
    document.body.classList.add("modo-impressao-cenas");
    const restaurar = function () {
      document.body.classList.remove("modo-impressao-cenas");
      if (estavaOculta) {
        elTabelaCenas.classList.add("tabela-cenas--oculta");
        elTabelaCenas.setAttribute("aria-hidden", "true");
      }
      window.removeEventListener("afterprint", restaurar);
    };
    window.addEventListener("afterprint", restaurar);
    setTimeout(function () {
      window.print();
      setTimeout(restaurar, 350);
    }, 0);
  }

  function sincronizarProjetor() {
    if (!canalApresentacao || modoProjetor) return;
    const ativo = getActive();
    const fundoSrc = (vFundo && (vFundo.currentSrc || vFundo.src)) || (ativo && (ativo.currentSrc || ativo.src)) || "";
    canalApresentacao.postMessage({
      type: "teatro-sync",
      topIdx: topIdx,
      currentTime: ativo ? ativo.currentTime || 0 : 0,
      paused: ativo ? Boolean(ativo.paused) : true,
      v0Src: videos[0] ? videos[0].currentSrc || videos[0].src || "" : "",
      v1Src: videos[1] ? videos[1].currentSrc || videos[1].src || "" : "",
      fundoSrc: fundoSrc,
    });
  }

  function aplicarEstadoNoProjetor(dados) {
    if (!modoProjetor || !dados || dados.type !== "teatro-sync") return;
    const forcarSilencio = function () {
      if (audioAmbiente) {
        audioAmbiente.pause();
        audioAmbiente.muted = true;
        audioAmbiente.volume = 0;
      }
      if (vFundo) {
        vFundo.muted = true;
        vFundo.volume = 0;
      }
      videos.forEach(function (v) {
        if (!v) return;
        v.muted = true;
        v.volume = 0;
      });
    };
    const setSrc = function (video, src) {
      if (!video || !src) return;
      const atual = video.getAttribute("data-sync-src") || "";
      if (atual === src) return;
      video.setAttribute("data-sync-src", src);
      video.src = src;
      video.load();
    };
    setSrc(videos[0], dados.v0Src);
    setSrc(videos[1], dados.v1Src);
    setSrc(vFundo, dados.fundoSrc);
    if (typeof dados.topIdx === "number" && dados.topIdx !== topIdx) {
      topIdx = dados.topIdx === 1 ? 1 : 0;
      setStackOrder();
    }
    const ativo = getActive();
    const t = Number(dados.currentTime || 0);
    if (ativo && Number.isFinite(t) && Math.abs((ativo.currentTime || 0) - t) > 0.25) {
      try {
        ativo.currentTime = t;
      } catch (e) {}
    }
    if (vFundo && Number.isFinite(t) && Math.abs((vFundo.currentTime || 0) - t) > 0.25) {
      try {
        vFundo.currentTime = t;
      } catch (e) {}
    }
    if (dados.paused) {
      if (ativo) ativo.pause();
      if (vFundo) vFundo.pause();
    } else {
      if (ativo) tentarPlayMedia(ativo);
      if (vFundo) tentarPlayMedia(vFundo);
    }
    forcarSilencio();
  }

  function configurarModoProjetor() {
    if (!modoProjetor) return;
    document.body.classList.add("modo-apresentacao-projetor");
    if (elPainel) {
      elPainel.classList.add("painel--oculto");
      elPainel.setAttribute("aria-hidden", "true");
    }
    if (elTabelaCenas) {
      elTabelaCenas.classList.add("tabela-cenas--oculta");
      elTabelaCenas.setAttribute("aria-hidden", "true");
    }
    if (audioAmbiente) {
      audioAmbiente.pause();
      audioAmbiente.muted = true;
      audioAmbiente.volume = 0;
    }
    if (vFundo) {
      vFundo.muted = true;
      vFundo.volume = 0;
    }
    videos.forEach(function (v) {
      if (!v) return;
      v.muted = true;
      v.volume = 0;
    });
    if (canalApresentacao) {
      canalApresentacao.onmessage = function (ev) {
        aplicarEstadoNoProjetor(ev && ev.data);
      };
    }
  }

  function iniciarApresentacao() {
    if (modoProjetor) return;
    document.body.classList.add("modo-apresentacao-controle");
    const urlProjetor = new URL(window.location.href);
    urlProjetor.searchParams.set("modo", "projetor");
    const janela = window.open(urlProjetor.toString(), "_blank");
    if (!janela) {
      const manual = window.prompt("Abra o projetor manualmente neste link:", urlProjetor.toString());
      if (manual == null) {
        document.body.classList.remove("modo-apresentacao-controle");
        return;
      }
    }
    sincronizarProjetor();
    timerSyncProjetor = window.setInterval(function () {
      sincronizarProjetor();
    }, 220);
  }

  function configurarSegmentoNoVideo(video, cena) {
    if (!video || !cena || !cena.hasSegment) return;
    video.__segmentStart = cena.start;
    video.__segmentEnd = cena.end;
    video.__segmentLoop = Boolean(cena.loop);
    video.__segmentReady = false;
  }

  function limparSegmentoNoVideo(video) {
    if (!video) return;
    video.__segmentStart = null;
    video.__segmentEnd = null;
    video.__segmentLoop = null;
    video.__segmentReady = false;
  }

  function ensureMasterSrc(video) {
    if (!video || !videoMaster) return;
    if (video.getAttribute("data-master-src") === videoMaster && video.src) return;
    video.setAttribute("data-master-src", videoMaster);
    video.preload = "auto";
    video.src = videoMaster;
    video.load();
  }

  function waitForCanPlay(video, done) {
    if (!video) return;
    if (video.readyState >= 3) {
      setTimeout(done, 0);
      return;
    }
    const onReady = function () {
      video.removeEventListener("canplay", onReady);
      video.removeEventListener("loadeddata", onReady);
      done();
    };
    video.addEventListener("canplay", onReady, { once: true });
    video.addEventListener("loadeddata", onReady, { once: true });
  }

  function esperarPrimeiroFrameRenderizado(video, done) {
    if (!video) return;
    if (typeof video.requestVideoFrameCallback === "function") {
      video.requestVideoFrameCallback(function () {
        done();
      });
      return;
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        done();
      });
    });
  }

  function anexarDesbloqueioAudioNaInteracao() {
    if (unlockAudioHandlersAttached) return;
    unlockAudioHandlersAttached = true;
    const unlock = function () {
      if (!audioAmbiente) return;
      audioAmbiente.muted = false;
      if (audioAmbiente.src) {
        const p = audioAmbiente.play();
        if (p && p.catch) p.catch(function () {});
      }
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      window.removeEventListener("touchstart", unlock, true);
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    window.addEventListener("touchstart", unlock, true);
  }

  function tentarPlayMedia(media) {
    if (!media || typeof media.play !== "function") return;
    const p = media.play();
    if (!p || !p.catch) return;
    p.catch(function () {
      /* Fallback para política de autoplay no primeiro carregamento */
      media.muted = true;
      const p2 = media.play();
      if (p2 && p2.catch) p2.catch(function () {});
      if (media === audioAmbiente) {
        anexarDesbloqueioAudioNaInteracao();
      }
    });
  }

  function seekAndPlaySegment(video, cena, cb) {
    if (!video || !cena || !cena.hasSegment) return;
    const start = Math.max(0, cena.start);
    let applied = false;
    const finish = function () {
      if (applied) return;
      applied = true;
      video.__segmentReady = true;
      cb();
    };
    const onSeeked = function () {
      video.removeEventListener("seeked", onSeeked);
      tentarPlayMedia(video);
      esperarPrimeiroFrameRenderizado(video, finish);
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    try {
      video.currentTime = start;
      if (Math.abs(video.currentTime - start) <= SEGMENT_TOLERANCE_SEC) {
        setTimeout(onSeeked, 0);
      }
    } catch (e) {
      video.removeEventListener("seeked", onSeeked);
      tentarPlayMedia(video);
      esperarPrimeiroFrameRenderizado(video, finish);
    }
  }

  function atribuirPreloadLegado() {
    const hid = getInactive();
    if (!hid) return;
    const next = cenas[indice + 1];
    if (!next || !next.telao) {
      hid.removeAttribute("src");
      hid.removeAttribute("data-cena");
      hid.muted = true;
      return;
    }
    if (hid.getAttribute("data-cena") === next.telao) return;
    hid.setAttribute("data-cena", next.telao);
    hid.muted = true;
    hid.preload = "auto";
    hid.src = next.telao;
    hid.load();
  }

  function atribuirPreloadTimeline() {
    const hid = getInactive();
    const next = cenas[indice + 1];
    if (!hid || !next || !next.hasSegment) return;
    ensureMasterSrc(hid);
    configurarSegmentoNoVideo(hid, next);
  }

  function carregarCenaPrimeiroLegado() {
    const c = cenas[0];
    if (!c || !videos[0] || !c.telao) return;
    const myGen = opLoadGen;
    const v0 = videos[0];
    v0.loop = false;
    limparSegmentoNoVideo(v0);
    atualizarMuteVideos();
    v0.src = c.telao;
    v0.load();
    let aplicou = false;
    const onC = function () {
      if (aplicou || myGen !== opLoadGen) return;
      aplicou = true;
      v0.removeEventListener("canplay", onC);
      v0.removeEventListener("loadeddata", onC);
      indice = 0;
      topIdx = 0;
      v0.setAttribute("data-cena", c.telao);
      setStackOrder();
      cenaInicialPronta = true;
      tentarPlayMedia(v0);
      atribuirPreloadLegado();
    };
    v0.addEventListener("canplay", onC, { once: true });
    v0.addEventListener("loadeddata", onC, { once: true });
    if (v0.readyState >= 3) setTimeout(onC, 0);
  }

  function carregarCenaPrimeiroTimeline() {
    const c = cenas[0];
    if (!c || !videos[0] || !c.hasSegment || !videoMaster) return;
    const myGen = opLoadGen;
    const v0 = videos[0];
    topIdx = 0;
    setStackOrder();
    ensureMasterSrc(v0);
    waitForCanPlay(v0, function () {
      if (myGen !== opLoadGen) return;
      indice = 0;
      configurarSegmentoNoVideo(v0, c);
      seekAndPlaySegment(v0, c, function () {
        if (myGen !== opLoadGen) return;
        cenaInicialPronta = true;
        atribuirPreloadTimeline();
      });
    });
  }

  function transicaoCenaLegado(c) {
    const myGen = opLoadGen;
    const inactive = getInactive();
    const keep = getActive();
    if (!inactive || !keep || !c || !c.telao) return;
    const apply = function () {
      if (myGen !== opLoadGen) return;
      let trocou = false;
      const onPlaying = function () {
        if (trocou || myGen !== opLoadGen) return;
        trocou = true;
        inactive.removeEventListener("playing", onPlaying);
        keep.pause();
        keep.muted = true;
        topIdx = 1 - topIdx;
        limparSegmentoNoVideo(getActive());
        setStackOrder();
        atribuirPreloadLegado();
      };
      inactive.addEventListener("playing", onPlaying, { once: true });
      tentarPlayMedia(inactive);
    };

    if (inactive.getAttribute("data-cena") === c.telao && inactive.readyState >= 3) {
      setTimeout(apply, 0);
      return;
    }
    inactive.muted = true;
    limparSegmentoNoVideo(inactive);
    inactive.setAttribute("data-cena", c.telao);
    inactive.preload = "auto";
    inactive.src = c.telao;
    inactive.load();
    waitForCanPlay(inactive, apply);
  }

  function transicaoCenaTimeline(c) {
    const myGen = opLoadGen;
    const inactive = getInactive();
    const keep = getActive();
    if (!inactive || !keep || !c || !c.hasSegment) return;
    ensureMasterSrc(inactive);
    waitForCanPlay(inactive, function () {
      if (myGen !== opLoadGen) return;
      configurarSegmentoNoVideo(inactive, c);
      inactive.muted = true;
      seekAndPlaySegment(inactive, c, function () {
        if (myGen !== opLoadGen) return;
        keep.pause();
        keep.muted = true;
        limparSegmentoNoVideo(keep);
        topIdx = 1 - topIdx;
        setStackOrder();
        atribuirPreloadTimeline();
      });
    });
  }

  function irParaIndice(alvo) {
    if (alvo < 0 || alvo >= cenas.length) return;
    if (!cenaInicialPronta) return;
    autoAdvancePending = false;
    opLoadGen += 1;
    indice = alvo;
    const c = cenas[indice];
    setPainel();
    if (usaTimelineMaster && c.hasSegment) {
      transicaoCenaTimeline(c);
    } else {
      transicaoCenaLegado(c);
    }
  }

  function indoPara(delta) {
    irParaIndice(indice + delta);
  }

  function tentarAutoAvancar() {
    if (autoAdvancePending) return;
    const atual = cenas[indice];
    if (!atual || atual.loop) return;
    if (indice >= cenas.length - 1) return;
    const prox = cenas[indice + 1];
    if (prox && !prox.loop) return;
    autoAdvancePending = true;
    setTimeout(function () {
      if (!autoAdvancePending) return;
      irParaIndice(indice + 1);
    }, 0);
  }

  function onVideoTimeUpdate(e) {
    const v = e && e.target;
    if (!v || v !== getActive()) return;
    agendarMirarVideoFundo();
    if (v.__segmentJumping) return;
    if (v.__segmentReady === false) return;
    if (!segmentoVideoCombinaComIndice(v)) return;
    const start = v.__segmentStart;
    const end = v.__segmentEnd;
    const loop = Boolean(v.__segmentLoop);
    if (!isFiniteNumber(start) || !isFiniteNumber(end) || end <= start) return;
    const cutPoint = loop ? end - LOOP_GUARD_SEC : end - SEGMENT_TOLERANCE_SEC;
    if (v.currentTime < cutPoint) return;
    if (loop) {
      v.__segmentJumping = true;
      v.pause();
      try {
        v.currentTime = Math.max(0, start + LOOP_RESTART_OFFSET_SEC);
      } catch (err) {}
      const p = v.play();
      if (p && p.finally) {
        p.finally(function () {
          v.__segmentJumping = false;
        });
      } else {
        v.__segmentJumping = false;
      }
    } else {
      v.pause();
      try {
        v.currentTime = Math.max(start, end - SEGMENT_TOLERANCE_SEC);
      } catch (err) {}
      tentarAutoAvancar();
    }
  }

  function onVideoEnded(e) {
    const v = e && e.target;
    if (!v || v !== getActive()) return;
    if (!segmentoVideoCombinaComIndice(v)) return;
    const start = v.__segmentStart;
    const loop = Boolean(v.__segmentLoop);
    if (isFiniteNumber(start) && loop) {
      try {
        v.currentTime = start;
      } catch (err) {}
      const p = v.play();
      if (p && p.catch) p.catch(function () {});
      return;
    }
    const c = cenas[indice];
    if (c && !c.loop) {
      tentarAutoAvancar();
      if (indice >= cenas.length - 1) {
        v.pause();
      }
    }
  }

  function executarComandoDirecional(tecla) {
    if (tecla === "ArrowDown") {
      if (isTabelaVisivel()) {
        ocultarTabelaCenas();
      } else {
        if (!isPainelOculto() && !isIndicadorDiscretoVisivel()) {
          ocultarPainel();
          mostrarIndicadorDiscreto();
        } else if (isIndicadorDiscretoVisivel()) {
          ocultarIndicadorDiscreto();
        } else {
          ocultarPainel();
        }
      }
      return;
    }
    if (tecla === "ArrowUp") {
      if (isIndicadorDiscretoVisivel()) {
        ocultarIndicadorDiscreto();
        mostrarPainel();
        return;
      }
      if (isPainelOculto()) {
        mostrarPainel();
        return;
      }
      if (!isTabelaVisivel()) {
        mostrarTabelaCenas();
      } else {
        ocultarTabelaCenas();
      }
      return;
    }
    if (tecla === "ArrowRight") {
      if (audioAmbiente && audioAmbiente.src) {
        audioAmbiente.muted = false;
        tentarPlayMedia(audioAmbiente);
      }
      indoPara(1);
      return;
    }
    if (tecla === "ArrowLeft") {
      if (audioAmbiente && audioAmbiente.src) {
        audioAmbiente.muted = false;
        tentarPlayMedia(audioAmbiente);
      }
      indoPara(-1);
    }
  }

  function determinarComandoPorPosicao(x, y, w, h) {
    if (w <= 0 || h <= 0) return null;
    const zonaHorizontalPrincipalTopo = h * 0.2;
    const zonaHorizontalPrincipalBase = h * 0.8;
    if (y >= zonaHorizontalPrincipalTopo && y <= zonaHorizontalPrincipalBase) {
      return x >= w / 2 ? "ArrowRight" : "ArrowLeft";
    }
    const dTop = y;
    const dRight = w - x;
    const dBottom = h - y;
    const dLeft = x;
    const min = Math.min(dTop, dRight, dBottom, dLeft);
    if (min === dTop) return "ArrowUp";
    if (min === dRight) return "ArrowRight";
    if (min === dBottom) return "ArrowDown";
    return "ArrowLeft";
  }

  function onTouchStart(e) {
    registrarInteracaoUsuario();
    if (!e.touches || e.touches.length !== 1) {
      touchStartPoint = null;
      return;
    }
    const t = e.touches[0];
    touchStartPoint = {
      x: t.clientX,
      y: t.clientY,
      ts: Date.now(),
    };
  }

  function onTouchEnd(e) {
    if (!touchStartPoint || !e.changedTouches || e.changedTouches.length !== 1) {
      touchStartPoint = null;
      return;
    }
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartPoint.x;
    const dy = t.clientY - touchStartPoint.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const elapsed = Date.now() - touchStartPoint.ts;
    touchStartPoint = null;
    // Considera somente toque rápido/estável para não quebrar rolagem.
    if (dist > 28 || elapsed > 700) return;
    const cmd = determinarComandoPorPosicao(t.clientX, t.clientY, window.innerWidth || 0, window.innerHeight || 0);
    if (!cmd) return;
    e.preventDefault();
    executarComandoDirecional(cmd);
  }

  function onKey(e) {
    registrarInteracaoUsuario();
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    executarComandoDirecional(e.key);
  }

  function clampVolume(n) {
    if (n == null || n !== n) return 0.5;
    return Math.max(0, Math.min(1, Number(n)));
  }

  function configurarVideoMaster(configVideoMaster) {
    videoMasterSources = null;
    videoMasterDefault = "360";
    videoMasterSelecionado = "360";
    videoMaster = "";
    if (typeof configVideoMaster === "string") {
      videoMaster = configVideoMaster.trim();
      return;
    }
    if (!configVideoMaster || typeof configVideoMaster !== "object") return;
    const fontes = configVideoMaster.sources && typeof configVideoMaster.sources === "object" ? configVideoMaster.sources : null;
    if (!fontes) return;
    const mapa = {};
    Object.keys(fontes).forEach(function (k) {
      const valor = fontes[k];
      if (typeof valor !== "string" || !valor.trim()) return;
      mapa[String(k).trim()] = valor.trim();
    });
    const chaves = Object.keys(mapa);
    if (!chaves.length) return;
    videoMasterSources = mapa;
    videoMasterDefault =
      configVideoMaster.default != null && String(configVideoMaster.default).trim()
        ? String(configVideoMaster.default).trim()
        : "360";
    const candidatas = [videoMasterDefault, "360", "480", "720"].concat(chaves);
    for (let i = 0; i < candidatas.length; i += 1) {
      const chave = candidatas[i];
      if (mapa[chave]) {
        videoMasterSelecionado = chave;
        videoMaster = mapa[chave];
        return;
      }
    }
  }

  function atualizarSeletorResolucao() {
    if (!elSelectResolucaoVideoMaster) return;
    if (!videoMasterSources || !Object.keys(videoMasterSources).length) {
      elSelectResolucaoVideoMaster.disabled = true;
      return;
    }
    const chaves = Object.keys(videoMasterSources).sort(function (a, b) {
      return Number(b) - Number(a);
    });
    elSelectResolucaoVideoMaster.innerHTML = chaves
      .map(function (k) {
        return "<option value=\"" + escaparHtml(k) + "\">" + escaparHtml(k) + "</option>";
      })
      .join("");
    elSelectResolucaoVideoMaster.value = videoMasterSelecionado;
    elSelectResolucaoVideoMaster.disabled = false;
  }

  function aplicarResolucaoVideoMaster(chave) {
    if (!videoMasterSources || !videoMasterSources[chave]) return;
    if (videoMasterSelecionado === chave) return;
    videoMasterSelecionado = chave;
    videoMaster = videoMasterSources[chave];
    if (!usaTimelineMaster || !cenaInicialPronta) return;
    autoAdvancePending = false;
    opLoadGen += 1;
    const c = cenas[indice];
    if (!c) return;
    setPainel();
    if (c.hasSegment) {
      transicaoCenaTimeline(c);
    } else {
      transicaoCenaLegado(c);
    }
  }

  async function baixarMidiaParaBlob(url) {
    if (!url) return "";
    if (offlineMediaMap.has(url)) return offlineMediaMap.get(url);
    const resposta = await fetch(url, { cache: "reload" });
    if (!resposta.ok) {
      throw new Error("Falha ao baixar mídia (" + resposta.status + ") em " + url);
    }
    const blob = await resposta.blob();
    const blobUrl = URL.createObjectURL(blob);
    offlineMediaMap.set(url, blobUrl);
    return blobUrl;
  }

  async function prepararMidiaParaUsoOffline() {
    if (!cenas.length && !videoMaster) return;
    if ($("boxRoteiro")) {
      $("boxRoteiro").textContent = "A descarregar mídia para uso offline…";
    }

    if (usaTimelineMaster && videoMaster) {
      videoMaster = await baixarMidiaParaBlob(videoMaster);
      return;
    }

    const origensLegado = [];
    const marcados = {};
    cenas.forEach(function (cena) {
      const src = typeof cena.telao === "string" ? cena.telao.trim() : "";
      if (!src || marcados[src]) return;
      marcados[src] = true;
      origensLegado.push(src);
    });

    for (let i = 0; i < origensLegado.length; i += 1) {
      const srcOriginal = origensLegado[i];
      const srcBlob = await baixarMidiaParaBlob(srcOriginal);
      cenas.forEach(function (cena) {
        if (cena.telao === srcOriginal) {
          cena.telao = srcBlob;
        }
      });
    }
  }

  function aplicarConfigAudio(amb) {
    if (!audioAmbiente) return;
    if (!amb || typeof amb !== "object") {
      audioAmbiente.pause();
      audioAmbiente.removeAttribute("src");
      audioAmbiente.removeAttribute("data-src");
      return;
    }
    const ficheiro = typeof amb.file === "string" && amb.file.trim() ? amb.file.trim() : "";
    const enabled = amb.enabled !== false;
    const vol = clampVolume(amb.volume);
    audioAmbiente.loop = true;
    audioAmbiente.volume = vol;
    if (elSliderVolumeFundo) {
      elSliderVolumeFundo.value = String(Math.round(vol * 100));
    }
    if (!ficheiro) {
      audioAmbiente.pause();
      audioAmbiente.removeAttribute("src");
      audioAmbiente.removeAttribute("data-src");
      return;
    }
    if (audioAmbiente.getAttribute("data-src") === ficheiro) {
      if (enabled) {
        audioAmbiente.muted = false;
        tentarPlayMedia(audioAmbiente);
      }
      else audioAmbiente.pause();
      return;
    }
    audioAmbiente.setAttribute("data-src", ficheiro);
    audioAmbiente.preload = "auto";
    audioAmbiente.src = ficheiro;
    audioAmbiente.load();
    if (!enabled) {
      audioAmbiente.pause();
      return;
    }
    const onCan = function () {
      audioAmbiente.removeEventListener("canplay", onCan);
      audioAmbiente.muted = false;
      tentarPlayMedia(audioAmbiente);
    };
    audioAmbiente.addEventListener("canplay", onCan, { once: true });
    if (audioAmbiente.readyState >= 2) setTimeout(onCan, 0);
  }

  function initVideoListeners() {
    videos.forEach(function (v) {
      v.addEventListener("ended", onVideoEnded);
      v.addEventListener("timeupdate", onVideoTimeUpdate);
      v.addEventListener("play", agendarMirarVideoFundo);
      v.addEventListener("pause", agendarMirarVideoFundo);
      v.addEventListener("seeked", agendarMirarVideoFundo);
      v.addEventListener("loadedmetadata", function () {
        ajustarDimensaoDoPalco();
        agendarMirarVideoFundo();
      });
    });
  }

  function carregarDados(data) {
    if (data && !Array.isArray(data) && Array.isArray(data.cenas)) {
      cenas = data.cenas.map(function (c, idx, arr) {
        return normalizarCena(c, idx, arr[idx + 1]);
      });
      configurarVideoMaster(data.videoMaster);
      usaTimelineMaster = Boolean(videoMaster);
      preloadMidiaOffline = Boolean(data.preloadMidiaOffline || data.forceOfflineMediaDownload);
      if (data.audio) aplicarConfigAudio(data.audio);
      return;
    }
    if (Array.isArray(data)) {
      cenas = data.map(function (c, idx, arr) {
        return normalizarCena(c, idx, arr[idx + 1]);
      });
      usaTimelineMaster = false;
      videoMaster = "";
      videoMasterSources = null;
      preloadMidiaOffline = false;
      return;
    }
    cenas = [];
    preloadMidiaOffline = false;
  }

  function boot() {
    if (videos.length < 2) {
      $("boxRoteiro").textContent = "Falta a estrutura v0/v1 do telão.";
      return;
    }
    topIdx = 0;
    setStackOrder();
    atualizarMuteVideos();
    if (vFundo) vFundo.muted = true;
    if (elSliderVolumeFundo && audioAmbiente) {
      elSliderVolumeFundo.value = String(Math.round((audioAmbiente.volume || 1) * 100));
      elSliderVolumeFundo.addEventListener("input", function () {
        const novoVolume = clampVolume(Number(elSliderVolumeFundo.value) / 100);
        audioAmbiente.volume = novoVolume;
      });
    }
    if (elSelectResolucaoVideoMaster) {
      elSelectResolucaoVideoMaster.addEventListener("change", function () {
        aplicarResolucaoVideoMaster(elSelectResolucaoVideoMaster.value);
      });
    }
    initVideoListeners();
    configurarModoProjetor();
    window.addEventListener("resize", ajustarDimensaoDoPalco);
    ajustarDimensaoDoPalco();
    agendarMirarVideoFundo();

    fetch(DATA_URL)
      .then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(async (data) => {
        carregarDados(data);
        atualizarSeletorResolucao();
        if (!cenas.length) {
          $("boxRoteiro").textContent = "Ficheiro de config sem cenas.";
          return;
        }
        if (preloadMidiaOffline) {
          try {
            await prepararMidiaParaUsoOffline();
          } catch (downloadErr) {
            if ($("boxRoteiro")) {
              $("boxRoteiro").textContent =
                "Não foi possível descarregar toda a mídia para offline. A reprodução seguirá em streaming. (" +
                (downloadErr && downloadErr.message) +
                ")";
            }
          }
        }
        if (!modoProjetor) {
          setPainel();
          if (usaTimelineMaster && cenas[0].hasSegment) {
            carregarCenaPrimeiroTimeline();
          } else {
            carregarCenaPrimeiroLegado();
          }
        } else {
          cenaInicialPronta = true;
        }
        if (elBtnImprimirCenas) {
          elBtnImprimirCenas.addEventListener("click", imprimirDetalheCenas);
        }
        if (elBtnApresentacao && !modoProjetor) {
          elBtnApresentacao.addEventListener("click", iniciarApresentacao);
        }
        if (!modoProjetor) {
          document.addEventListener("pointerdown", registrarInteracaoUsuario, { capture: true, passive: true });
          document.addEventListener("keydown", onKey, true);
          document.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
          document.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
        }
      })
      .catch((err) => {
        $("boxRoteiro").textContent =
          "Não foi possível carregar " + DATA_URL + " — use um servidor HTTP local. (" + (err && err.message) + ")";
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
