<script def>
{
  "navigationBarTitleText": "小说阅读",
  "target": "_blank",
  "description": "默认续读上次小说阅读位置，首次打开进入 2 列头部指针小说书架；长篇小说支持 100 章/桶分级选章、自定义视窗及 Notion 按节书摘。",
  "disableScroll": true,
  "usingComponents": {
    "reader-card": "/components/reader-card/index"
  },
  "schema": {
    "data": {
      "type": "object",
      "properties": {}
    }
  }
}
</script>

<script setup>
import config from '../../generated/config.js';
import { createNovelDataSource } from '../../lib/novel-data-source.js';
import { createNovelExperience, AGENT_MARKER } from '../../lib/novel-experience.js';
import { getHostViewport, highlightLineFields, lineFields } from '../../lib/agent-layout.js';
import { createNovelGridController, initialGridData } from '../../lib/novel-grid-pointer.js';
import { createDocHubClient } from '../../lib/dochub-client.js';

function menuSlotFields(items = [], choiceIndex = 0, menuStart = 0, menuEnd = 6) {
  const slice = Array.isArray(items) ? items.slice(menuStart, Math.min(menuEnd, menuStart + 6)) : [];
  const out = {};
  for (let i = 0; i < 6; i++) {
    const item = slice[i];
    const realIdx = menuStart + i;
    out[`menu${i}Label`] = item ? item.label : '';
    out[`menu${i}Right`] = item ? (item.right || '') : '';
    out[`menu${i}Focused`] = Boolean(item && realIdx === choiceIndex);
    out[`menu${i}Index`] = item ? realIdx : -1;
  }
  return out;
}

export default {
  data: {
    mode: 'loading',
    screen: 'shelf',
    titleLabel: '小说阅读',
    sectionLabel: '',
    ...lineFields([]),
    ...highlightLineFields(),
    ...menuSlotFields([], 0, 0, 6),
    rowCount: 10,
    listRow: -1,
    viewportEditing: false,
    viewportHeight: 352,
    viewportTop: 0,
    notice: '',
    notionBound: false,
    notionTargetTitle: '',
    notionPersistence: 'session',
    pairingCode: '',
    pairingStatus: '',
    pairingError: '',
    clipSummary: '',
    clipConfirmIndex: 0,
    ...initialGridData(),
  },
  syncSensors(state) {
    if (this.gridPointer) this.gridPointer.sync(state, this.pageVisible);
  },
  exitAgent() {
    this.pageVisible = false;
    if (this.gridPointer) this.gridPointer.destroy();
    if (typeof wx !== 'undefined' && typeof wx.exitMiniProgram === 'function') {
      try {
        wx.exitMiniProgram({
          fail: () => {
            try { if (typeof window !== 'undefined' && typeof window.close === 'function') window.close(); } catch { /* Host controls close. */ }
          },
        });
        return true;
      } catch { /* Fallback to window.close below. */ }
    }
    if (typeof window !== 'undefined' && typeof window.close === 'function') {
      try { window.close(); return true; } catch { /* Host controls close. */ }
    }
    return false;
  },
  onLoad() {
    const hostViewport = getHostViewport();
    this.hostKey = hostViewport.width + ':' + hostViewport.height;
    this.pageVisible = true;
    this.lastViewState = null;

    this.gridPointer = createNovelGridController({
      onPatch: (patch) => this.setData(patch),
      onSelectBook: (bookId) => { if (this.experience) this.experience.selectBookById(bookId); },
      onSelectBucket: (bucketIndex) => { if (this.experience) this.experience.selectBucket(bucketIndex); },
      onSelectChapter: (chapterNum) => { if (this.experience) this.experience.selectChapter(chapterNum); },
      onOpenHistory: () => { if (this.experience) this.experience.openHistory(); },
      onResumeBook: () => { if (this.experience) this.experience.resumeCurrentBook(); },
      onToggleOrder: () => { if (this.experience) this.experience.toggleChapterOrder(); },
      onGoShelf: () => { if (this.experience) this.experience.showShelf(); },
      onGoBuckets: () => { if (this.experience) this.experience.openBuckets(); },
    });

    this.experience = createNovelExperience({
      hostViewport,
      enableViewport: true,
      dochubClient: createDocHubClient({ config }),
      ...createNovelDataSource({ config, prefetchNext: true }),
      onExit: () => this.exitAgent(),
      onChange: (patch) => {
        this.lastViewState = patch;
        const {
          catalogBooks,
          progressByBook,
          currentBookMeta,
          currentBookProgress,
          bucketChapters,
          menuItems,
          ...viewPatch
        } = patch;
        this.setData({
          ...viewPatch,
          ...menuSlotFields(menuItems, patch.choiceIndex, patch.menuStart, patch.menuEnd),
        });
        this.syncSensors(patch);
      },
    });
    this.experience.start();
  },
  refreshLayout() {
    if (!this.experience) return;
    const hostViewport = getHostViewport();
    const key = hostViewport.width + ':' + hostViewport.height;
    if (key !== this.hostKey) {
      this.hostKey = key;
      this.experience.setHostViewport(hostViewport);
    }
  },
  onReady() {
    this.refreshLayout();
    const summary = this.experience && typeof this.experience.getStartupSummary === 'function'
      ? this.experience.getStartupSummary()
      : null;
    console.log('[RIN]', AGENT_MARKER, summary ? `persist=${summary.persistence} latest=${summary.latest}` : '');
  },
  onShow() {
    this.pageVisible = true;
    this.refreshLayout();
    if (this.experience) this.experience.show();
    this.syncSensors(this.lastViewState);
  },
  onTargetChanged() { this.refreshLayout(); },
  onStatusBarChange() { this.refreshLayout(); },
  onHide() {
    this.pageVisible = false;
    if (this.gridPointer) this.gridPointer.stop();
    if (this.experience) this.experience.hide();
  },
  onUnload() {
    this.pageVisible = false;
    if (this.gridPointer) { this.gridPointer.destroy(); this.gridPointer = null; }
    if (this.experience) this.experience.destroy();
    this.experience = null;
  },
  onVoiceWakeup(event) {
    if (!this.experience) return;
    this.refreshLayout();
    if (this.experience.handleVoiceWakeup(event)) {
      if (typeof event?.preventDefault === 'function') event.preventDefault();
    }
  },
  onKeyUp(event) {
    if (!this.experience) return;
    this.refreshLayout();
    const code = event.code;
    if (code === 'Backspace') {
      // Cancel host default synchronously only when handled internally.
      if (this.experience.canHandleBack()) {
        event.preventDefault();
        this.experience.handleBack();
      } else if (this.gridPointer) {
        this.gridPointer.stop();
      }
      return;
    }
    if (this.gridPointer && this.gridPointer.isActive()) {
      if (code === 'Enter') {
        event.preventDefault();
        this.experience.openMenu();
        return;
      }
      if (code === 'ArrowUp' || code === 'ArrowDown') {
        event.preventDefault();
        const scene = this.gridPointer.getScene();
        const step = Math.max(80, Math.round((scene?.clipHeight || 160) * 0.75));
        this.gridPointer.scrollBy(code === 'ArrowUp' ? -step : step);
        return;
      }
    }
    if (code === 'ArrowDown' || code === 'ArrowUp' || code === 'Enter') {
      event.preventDefault();
      this.experience.handleKey(code);
      return;
    }
    if (code === 'ArrowLeft' || code === 'ArrowRight') {
      if (this.experience.handleKey(code)) event.preventDefault();
    }
  },
  onReaderActivate() { if (this.experience) this.experience.activate(); },
  onChooseMenu(event) {
    const idx = event?.detail?.index;
    if (this.experience && Number.isSafeInteger(idx) && idx >= 0) this.experience.chooseMenuIndex(idx);
  },
  onConfirmClipSave() { if (this.experience) this.experience.confirmClipSave(); },
  onContinueClipSelect() { if (this.experience) this.experience.continueClipSelect(); },
  onCancelClipSelect() { if (this.experience) this.experience.cancelClipSelect(); },
  onGridHeaderTap(event) {
    const id = event?.currentTarget?.dataset?.id;
    if (this.gridPointer && id) this.gridPointer.clickHeaderButton(id);
  },
};
</script>

<page>
  <view class="reader-page">
    <view class="card-host" style="margin-top: {{viewportTop}}px; height: {{viewportHeight}}px;">
      <view ink:if="{{gridMode}}" class="grid-root">
        <view
          ink:for="{{gridHdrButtons}}"
          ink:key="id"
          data-id="{{item.id}}"
          class="hdr-btn {{gridActiveId === item.id ? 'is-active' : ''}}"
          style="{{item.style}}"
          catchtap="onGridHeaderTap"
        >
          <text class="hdr-text {{gridActiveId === item.id ? 'is-active-text' : ''}}">{{item.label}}</text>
        </view>
        <text class="hdr-title" style="left: {{gridHeaderTitleLeft}}px; right: {{gridHeaderTitleRight}}px;">{{gridHeaderTitle}}</text>

        <view class="grid-clip" style="top: {{gridClipTop}}px; height: {{gridClipHeight}}px;">
          <view class="grid-content" style="top: {{gridContentTop}}px; height: {{gridContentHeight}}px;">
            <view
              ink:for="{{gridCells}}"
              ink:key="id"
              class="grid-cell {{item.isCard ? 'shelf-card' : ''}} {{item.isCurrent ? 'is-current' : ''}}"
              style="{{item.style}}"
            >
              <text class="grid-cell-text" style="{{item.textStyle}}">{{item.label}}</text>
              <text ink:if="{{item.sub}}" class="grid-cell-sub" style="{{item.subStyle}}">{{item.sub}}</text>
            </view>
            <view
              ink:if="{{gridOverlayVisible}}"
              class="grid-cell grid-cell-active {{gridOverlayIsCard ? 'shelf-card' : ''}}"
              style="left: {{gridOverlayX}}px; top: {{gridOverlayY}}px; width: {{gridOverlayW}}px; height: {{gridOverlayH}}px;"
            >
              <text class="grid-cell-text grid-cell-active-text" style="font-size: {{gridOverlayFontSize}}px;">{{gridOverlayLabel}}</text>
              <text ink:if="{{gridOverlaySub}}" class="grid-cell-sub grid-cell-active-sub" style="font-size: {{gridOverlaySubFontSize}}px;">{{gridOverlaySub}}</text>
            </view>
          </view>
        </view>

        <view ink:if="{{gridEdgeTopVisible}}" class="edge-bar edge-top {{gridEdgeTopEngaged ? 'edge-engaged' : ''}}" style="top: {{gridClipTop}}px;">
          <text class="edge-label {{gridEdgeTopEngaged ? 'edge-label-engaged' : ''}}">▲ 上缘滚动</text>
        </view>
        <view ink:if="{{gridEdgeBottomVisible}}" class="edge-bar edge-bottom {{gridEdgeBottomEngaged ? 'edge-engaged' : ''}}">
          <text class="edge-label {{gridEdgeBottomEngaged ? 'edge-label-engaged' : ''}}">▼ 下缘滚动</text>
        </view>

        <view ink:if="{{gridShowScrollbar}}" class="scrollbar-track" style="top: {{gridClipTop}}px; height: {{gridClipHeight}}px;">
          <view class="scrollbar-thumb" style="top: {{gridThumbTop}}px; height: {{gridThumbHeight}}px;"></view>
        </view>

        <view ink:if="{{gridDwellWidth > 0}}" class="dwell-bar" style="width: {{gridDwellWidth}}px;"></view>

        <view class="grid-footer">
          <text class="footer-left">{{gridFooterLeft}}</text>
          <text class="footer-right">{{gridFooterRight}}</text>
        </view>

        <view ink:if="{{pointerVisible}}" class="cursor-ring" style="left: {{pointerX}}px; top: {{pointerY}}px;">
          <view class="cursor-inner">
            <view class="cursor-dot"></view>
          </view>
        </view>
      </view>

      <reader-card
        ink:else
        rowCount="{{rowCount}}"
        mode="{{mode}}"
        listRow="{{listRow}}"
        titleLabel="{{titleLabel}}"
        sectionLabel="{{sectionLabel}}"
        viewportEditing="{{viewportEditing}}"
        notice="{{notice}}"
        line1="{{line1}}" line2="{{line2}}" line3="{{line3}}" line4="{{line4}}"
        line5="{{line5}}" line6="{{line6}}" line7="{{line7}}" line8="{{line8}}"
        line9="{{line9}}" line10="{{line10}}" line11="{{line11}}" line12="{{line12}}"
        line13="{{line13}}" line14="{{line14}}" line15="{{line15}}" line16="{{line16}}"
        line1Pre="{{line1Pre}}" line1Hl="{{line1Hl}}" line1Post="{{line1Post}}"
        line2Pre="{{line2Pre}}" line2Hl="{{line2Hl}}" line2Post="{{line2Post}}"
        line3Pre="{{line3Pre}}" line3Hl="{{line3Hl}}" line3Post="{{line3Post}}"
        line4Pre="{{line4Pre}}" line4Hl="{{line4Hl}}" line4Post="{{line4Post}}"
        line5Pre="{{line5Pre}}" line5Hl="{{line5Hl}}" line5Post="{{line5Post}}"
        line6Pre="{{line6Pre}}" line6Hl="{{line6Hl}}" line6Post="{{line6Post}}"
        line7Pre="{{line7Pre}}" line7Hl="{{line7Hl}}" line7Post="{{line7Post}}"
        line8Pre="{{line8Pre}}" line8Hl="{{line8Hl}}" line8Post="{{line8Post}}"
        line9Pre="{{line9Pre}}" line9Hl="{{line9Hl}}" line9Post="{{line9Post}}"
        line10Pre="{{line10Pre}}" line10Hl="{{line10Hl}}" line10Post="{{line10Post}}"
        line11Pre="{{line11Pre}}" line11Hl="{{line11Hl}}" line11Post="{{line11Post}}"
        line12Pre="{{line12Pre}}" line12Hl="{{line12Hl}}" line12Post="{{line12Post}}"
        line13Pre="{{line13Pre}}" line13Hl="{{line13Hl}}" line13Post="{{line13Post}}"
        line14Pre="{{line14Pre}}" line14Hl="{{line14Hl}}" line14Post="{{line14Post}}"
        line15Pre="{{line15Pre}}" line15Hl="{{line15Hl}}" line15Post="{{line15Post}}"
        line16Pre="{{line16Pre}}" line16Hl="{{line16Hl}}" line16Post="{{line16Post}}"
        menu0Label="{{menu0Label}}" menu0Right="{{menu0Right}}" menu0Focused="{{menu0Focused}}" menu0Index="{{menu0Index}}"
        menu1Label="{{menu1Label}}" menu1Right="{{menu1Right}}" menu1Focused="{{menu1Focused}}" menu1Index="{{menu1Index}}"
        menu2Label="{{menu2Label}}" menu2Right="{{menu2Right}}" menu2Focused="{{menu2Focused}}" menu2Index="{{menu2Index}}"
        menu3Label="{{menu3Label}}" menu3Right="{{menu3Right}}" menu3Focused="{{menu3Focused}}" menu3Index="{{menu3Index}}"
        menu4Label="{{menu4Label}}" menu4Right="{{menu4Right}}" menu4Focused="{{menu4Focused}}" menu4Index="{{menu4Index}}"
        menu5Label="{{menu5Label}}" menu5Right="{{menu5Right}}" menu5Focused="{{menu5Focused}}" menu5Index="{{menu5Index}}"
        notionBound="{{notionBound}}"
        notionTargetTitle="{{notionTargetTitle}}"
        notionPersistence="{{notionPersistence}}"
        pairingCode="{{pairingCode}}"
        pairingStatus="{{pairingStatus}}"
        pairingError="{{pairingError}}"
        clipSummary="{{clipSummary}}"
        clipConfirmIndex="{{clipConfirmIndex}}"
        bindreaderactivate="onReaderActivate"
        bindchoosemenu="onChooseMenu"
        bindconfirmclipsave="onConfirmClipSave"
        bindcontinueclipselect="onContinueClipSelect"
        bindcancelclipselect="onCancelClipSelect"
      />
    </view>
  </view>
</page>

<style>
.reader-page {
  width: 100%;
  height: 100%;
  background-color: #000000;
  color: #40ff5e;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
}
.card-host { width: 100%; height: 100%; flex-shrink: 0; }
reader-card { display: block; width: 100%; height: 100%; }
.grid-root {
  position: relative;
  width: 100%;
  height: 100%;
  background-color: #000000;
  color: #40ff5e;
  overflow: hidden;
}
.hdr-btn {
  position: absolute;
  top: 6px;
  height: 26px;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  border: 1px solid #268a38;
  border-radius: 4px;
  background-color: #000000;
}
.hdr-title {
  position: absolute;
  top: 9px;
  height: 20px;
  font-size: 14px;
  line-height: 20px;
  color: #40ff5e;
  white-space: nowrap;
  overflow: hidden;
}
.hdr-text { font-size: 13px; line-height: 18px; color: #40ff5e; white-space: nowrap; }
.is-active { background-color: #40ff5e; border-color: #40ff5e; }
.is-active-text { color: #000000; }
.grid-clip { position: absolute; left: 0; width: 100%; overflow: hidden; }
.grid-content { position: absolute; left: 0; width: 100%; }
.grid-cell {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 1px solid #1f7a30;
  border-radius: 4px;
  background-color: #000000;
  overflow: hidden;
}
.grid-cell.shelf-card { align-items: flex-start; padding: 6px 10px; gap: 3px; }
.grid-cell.is-current { border: 2px solid #40ff5e; }
.grid-cell-text { color: #40ff5e; white-space: nowrap; line-height: 20px; overflow: hidden; }
.grid-cell-sub { color: #2fb84a; white-space: nowrap; line-height: 15px; overflow: hidden; }
.grid-cell-active { background-color: #40ff5e; border: 2px solid #afffc7; }
.grid-cell-active-text { color: #000000; }
.grid-cell-active-sub { color: #062b0d; }
.edge-bar {
  position: absolute;
  left: 148px;
  width: 172px;
  height: 16px;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  background-color: #08240e;
  border: 1px solid #28963c;
  border-radius: 3px;
}
.edge-bottom { bottom: 30px; }
.edge-engaged { background-color: #40ff5e; border-color: #afffc7; }
.edge-label { font-size: 11px; line-height: 14px; color: #40ff5e; white-space: nowrap; }
.edge-label-engaged { color: #000000; }
.scrollbar-track { position: absolute; right: 4px; width: 4px; background-color: #0c2e13; border-radius: 2px; }
.scrollbar-thumb { position: absolute; left: 0; width: 4px; background-color: #40ff5e; border-radius: 2px; }
.dwell-bar { position: absolute; left: 12px; bottom: 26px; height: 3px; background-color: #afffc7; }
.grid-footer {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 4px;
  height: 22px;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  border-top: 1px solid #1f7a30;
  padding-top: 2px;
  background-color: #000000;
}
.footer-left { font-size: 12px; line-height: 18px; color: #40ff5e; flex-shrink: 1; overflow: hidden; white-space: nowrap; }
.footer-right { font-size: 12px; line-height: 18px; color: #32ad48; flex-shrink: 0; margin-left: 8px; white-space: nowrap; }
.cursor-ring {
  position: absolute;
  width: 18px;
  height: 18px;
  margin-left: -9px;
  margin-top: -9px;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  border: 2px solid #afffc7;
  border-radius: 9px;
  background-color: #000000;
}
.cursor-inner {
  width: 10px;
  height: 10px;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  background-color: #000000;
}
.cursor-dot { width: 4px; height: 4px; border-radius: 2px; background-color: #afffc7; }
</style>
