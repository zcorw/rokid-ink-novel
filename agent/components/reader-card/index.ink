<script def>
{
  "component": true
}
</script>

<script setup>
export default {
  properties: {
    titleLabel: { type: String, value: '小说阅读' },
    sectionLabel: { type: String, value: '' },
    line1: { type: String, value: '' },
    line2: { type: String, value: '' },
    line3: { type: String, value: '' },
    line4: { type: String, value: '' },
    line5: { type: String, value: '' },
    line6: { type: String, value: '' },
    line7: { type: String, value: '' },
    line8: { type: String, value: '' },
    line9: { type: String, value: '' },
    line10: { type: String, value: '' },
    line11: { type: String, value: '' },
    line12: { type: String, value: '' },
    line13: { type: String, value: '' },
    line14: { type: String, value: '' },
    line15: { type: String, value: '' },
    line16: { type: String, value: '' },
    line1Pre: { type: String, value: '' }, line1Hl: { type: String, value: '' }, line1Post: { type: String, value: '' },
    line2Pre: { type: String, value: '' }, line2Hl: { type: String, value: '' }, line2Post: { type: String, value: '' },
    line3Pre: { type: String, value: '' }, line3Hl: { type: String, value: '' }, line3Post: { type: String, value: '' },
    line4Pre: { type: String, value: '' }, line4Hl: { type: String, value: '' }, line4Post: { type: String, value: '' },
    line5Pre: { type: String, value: '' }, line5Hl: { type: String, value: '' }, line5Post: { type: String, value: '' },
    line6Pre: { type: String, value: '' }, line6Hl: { type: String, value: '' }, line6Post: { type: String, value: '' },
    line7Pre: { type: String, value: '' }, line7Hl: { type: String, value: '' }, line7Post: { type: String, value: '' },
    line8Pre: { type: String, value: '' }, line8Hl: { type: String, value: '' }, line8Post: { type: String, value: '' },
    line9Pre: { type: String, value: '' }, line9Hl: { type: String, value: '' }, line9Post: { type: String, value: '' },
    line10Pre: { type: String, value: '' }, line10Hl: { type: String, value: '' }, line10Post: { type: String, value: '' },
    line11Pre: { type: String, value: '' }, line11Hl: { type: String, value: '' }, line11Post: { type: String, value: '' },
    line12Pre: { type: String, value: '' }, line12Hl: { type: String, value: '' }, line12Post: { type: String, value: '' },
    line13Pre: { type: String, value: '' }, line13Hl: { type: String, value: '' }, line13Post: { type: String, value: '' },
    line14Pre: { type: String, value: '' }, line14Hl: { type: String, value: '' }, line14Post: { type: String, value: '' },
    line15Pre: { type: String, value: '' }, line15Hl: { type: String, value: '' }, line15Post: { type: String, value: '' },
    line16Pre: { type: String, value: '' }, line16Hl: { type: String, value: '' }, line16Post: { type: String, value: '' },
    rowCount: { type: Number, value: 10 },
    mode: { type: String, value: 'loading' },
    listRow: { type: Number, value: -1 },
    viewportEditing: { type: Boolean, value: false },
    notice: { type: String, value: '' },
    menu0Label: { type: String, value: '' }, menu0Right: { type: String, value: '' }, menu0Focused: { type: Boolean, value: false }, menu0Index: { type: Number, value: -1 },
    menu1Label: { type: String, value: '' }, menu1Right: { type: String, value: '' }, menu1Focused: { type: Boolean, value: false }, menu1Index: { type: Number, value: -1 },
    menu2Label: { type: String, value: '' }, menu2Right: { type: String, value: '' }, menu2Focused: { type: Boolean, value: false }, menu2Index: { type: Number, value: -1 },
    menu3Label: { type: String, value: '' }, menu3Right: { type: String, value: '' }, menu3Focused: { type: Boolean, value: false }, menu3Index: { type: Number, value: -1 },
    menu4Label: { type: String, value: '' }, menu4Right: { type: String, value: '' }, menu4Focused: { type: Boolean, value: false }, menu4Index: { type: Number, value: -1 },
    menu5Label: { type: String, value: '' }, menu5Right: { type: String, value: '' }, menu5Focused: { type: Boolean, value: false }, menu5Index: { type: Number, value: -1 },
    notionBound: { type: Boolean, value: false },
    notionTargetTitle: { type: String, value: '' },
    notionPersistence: { type: String, value: 'session' },
    pairingCode: { type: String, value: '' },
    pairingStatus: { type: String, value: '' },
    pairingError: { type: String, value: '' },
    clipSummary: { type: String, value: '' },
    clipConfirmIndex: { type: Number, value: 0 },
  },
  methods: {
    activateReader() {
      if (!['reading-menu', 'shelf-menu', 'notion-binding', 'loading', 'translate-loading', 'clip-confirm', 'clip-saving'].includes(this.data.mode)) {
        this.triggerEvent('readeractivate');
      }
    },
    chooseMenu0() { this.triggerEvent('choosemenu', { index: this.data.menu0Index }); },
    chooseMenu1() { this.triggerEvent('choosemenu', { index: this.data.menu1Index }); },
    chooseMenu2() { this.triggerEvent('choosemenu', { index: this.data.menu2Index }); },
    chooseMenu3() { this.triggerEvent('choosemenu', { index: this.data.menu3Index }); },
    chooseMenu4() { this.triggerEvent('choosemenu', { index: this.data.menu4Index }); },
    chooseMenu5() { this.triggerEvent('choosemenu', { index: this.data.menu5Index }); },
    confirmClipSave() { this.triggerEvent('confirmclipsave'); },
    continueClipSelect() { this.triggerEvent('continueclipselect'); },
    cancelClipSelect() { this.triggerEvent('cancelclipselect'); },
  },
};
</script>

<template>
  <view class="card {{viewportEditing ? 'viewport-editing' : ''}}" bindtap="activateReader">
    <view class="header">
      <text class="title">{{titleLabel}}</text>
      <text class="section">{{sectionLabel}}</text>
    </view>

    <view class="body" ink:if="{{mode === 'reading' || mode === 'translate-select' || mode === 'translate-result' || mode === 'clip-select' || mode === 'clip-confirm' || mode === 'clip-saving' || mode === 'clip-error'}}">
      <view class="lines">
        <view ink:if="{{rowCount > 0 && line1Hl}}" class="body-line-row"><text ink:if="{{line1Pre}}" class="body-seg">{{line1Pre}}</text><text class="body-seg highlighted-text">{{line1Hl}}</text><text ink:if="{{line1Post}}" class="body-seg">{{line1Post}}</text></view>
        <text ink:elif="{{rowCount > 0}}" class="body-line">{{line1}}</text>
        <view ink:if="{{rowCount > 1 && line2Hl}}" class="body-line-row"><text ink:if="{{line2Pre}}" class="body-seg">{{line2Pre}}</text><text class="body-seg highlighted-text">{{line2Hl}}</text><text ink:if="{{line2Post}}" class="body-seg">{{line2Post}}</text></view>
        <text ink:elif="{{rowCount > 1}}" class="body-line">{{line2}}</text>
        <view ink:if="{{rowCount > 2 && line3Hl}}" class="body-line-row"><text ink:if="{{line3Pre}}" class="body-seg">{{line3Pre}}</text><text class="body-seg highlighted-text">{{line3Hl}}</text><text ink:if="{{line3Post}}" class="body-seg">{{line3Post}}</text></view>
        <text ink:elif="{{rowCount > 2}}" class="body-line">{{line3}}</text>
        <view ink:if="{{rowCount > 3 && line4Hl}}" class="body-line-row"><text ink:if="{{line4Pre}}" class="body-seg">{{line4Pre}}</text><text class="body-seg highlighted-text">{{line4Hl}}</text><text ink:if="{{line4Post}}" class="body-seg">{{line4Post}}</text></view>
        <text ink:elif="{{rowCount > 3}}" class="body-line">{{line4}}</text>
        <view ink:if="{{rowCount > 4 && line5Hl}}" class="body-line-row"><text ink:if="{{line5Pre}}" class="body-seg">{{line5Pre}}</text><text class="body-seg highlighted-text">{{line5Hl}}</text><text ink:if="{{line5Post}}" class="body-seg">{{line5Post}}</text></view>
        <text ink:elif="{{rowCount > 4}}" class="body-line">{{line5}}</text>
        <view ink:if="{{rowCount > 5 && line6Hl}}" class="body-line-row"><text ink:if="{{line6Pre}}" class="body-seg">{{line6Pre}}</text><text class="body-seg highlighted-text">{{line6Hl}}</text><text ink:if="{{line6Post}}" class="body-seg">{{line6Post}}</text></view>
        <text ink:elif="{{rowCount > 5}}" class="body-line">{{line6}}</text>
        <view ink:if="{{rowCount > 6 && line7Hl}}" class="body-line-row"><text ink:if="{{line7Pre}}" class="body-seg">{{line7Pre}}</text><text class="body-seg highlighted-text">{{line7Hl}}</text><text ink:if="{{line7Post}}" class="body-seg">{{line7Post}}</text></view>
        <text ink:elif="{{rowCount > 6}}" class="body-line">{{line7}}</text>
        <view ink:if="{{rowCount > 7 && line8Hl}}" class="body-line-row"><text ink:if="{{line8Pre}}" class="body-seg">{{line8Pre}}</text><text class="body-seg highlighted-text">{{line8Hl}}</text><text ink:if="{{line8Post}}" class="body-seg">{{line8Post}}</text></view>
        <text ink:elif="{{rowCount > 7}}" class="body-line">{{line8}}</text>
        <view ink:if="{{rowCount > 8 && line9Hl}}" class="body-line-row"><text ink:if="{{line9Pre}}" class="body-seg">{{line9Pre}}</text><text class="body-seg highlighted-text">{{line9Hl}}</text><text ink:if="{{line9Post}}" class="body-seg">{{line9Post}}</text></view>
        <text ink:elif="{{rowCount > 8}}" class="body-line">{{line9}}</text>
        <view ink:if="{{rowCount > 9 && line10Hl}}" class="body-line-row"><text ink:if="{{line10Pre}}" class="body-seg">{{line10Pre}}</text><text class="body-seg highlighted-text">{{line10Hl}}</text><text ink:if="{{line10Post}}" class="body-seg">{{line10Post}}</text></view>
        <text ink:elif="{{rowCount > 9}}" class="body-line">{{line10}}</text>
        <view ink:if="{{rowCount > 10 && line11Hl}}" class="body-line-row"><text ink:if="{{line11Pre}}" class="body-seg">{{line11Pre}}</text><text class="body-seg highlighted-text">{{line11Hl}}</text><text ink:if="{{line11Post}}" class="body-seg">{{line11Post}}</text></view>
        <text ink:elif="{{rowCount > 10}}" class="body-line">{{line11}}</text>
        <view ink:if="{{rowCount > 11 && line12Hl}}" class="body-line-row"><text ink:if="{{line12Pre}}" class="body-seg">{{line12Pre}}</text><text class="body-seg highlighted-text">{{line12Hl}}</text><text ink:if="{{line12Post}}" class="body-seg">{{line12Post}}</text></view>
        <text ink:elif="{{rowCount > 11}}" class="body-line">{{line12}}</text>
        <view ink:if="{{rowCount > 12 && line13Hl}}" class="body-line-row"><text ink:if="{{line13Pre}}" class="body-seg">{{line13Pre}}</text><text class="body-seg highlighted-text">{{line13Hl}}</text><text ink:if="{{line13Post}}" class="body-seg">{{line13Post}}</text></view>
        <text ink:elif="{{rowCount > 12}}" class="body-line">{{line13}}</text>
        <view ink:if="{{rowCount > 13 && line14Hl}}" class="body-line-row"><text ink:if="{{line14Pre}}" class="body-seg">{{line14Pre}}</text><text class="body-seg highlighted-text">{{line14Hl}}</text><text ink:if="{{line14Post}}" class="body-seg">{{line14Post}}</text></view>
        <text ink:elif="{{rowCount > 13}}" class="body-line">{{line14}}</text>
        <view ink:if="{{rowCount > 14 && line15Hl}}" class="body-line-row"><text ink:if="{{line15Pre}}" class="body-seg">{{line15Pre}}</text><text class="body-seg highlighted-text">{{line15Hl}}</text><text ink:if="{{line15Post}}" class="body-seg">{{line15Post}}</text></view>
        <text ink:elif="{{rowCount > 14}}" class="body-line">{{line15}}</text>
        <view ink:if="{{rowCount > 15 && line16Hl}}" class="body-line-row"><text ink:if="{{line16Pre}}" class="body-seg">{{line16Pre}}</text><text class="body-seg highlighted-text">{{line16Hl}}</text><text ink:if="{{line16Post}}" class="body-seg">{{line16Post}}</text></view>
        <text ink:elif="{{rowCount > 15}}" class="body-line">{{line16}}</text>
      </view>
    </view>

    <view class="lines" ink:if="{{mode === 'library-list'}}">
      <text ink:if="{{rowCount > 0}}" class="body-line {{listRow === 0 ? 'selected-line' : ''}}">{{line1}}</text>
      <text ink:if="{{rowCount > 1}}" class="body-line {{listRow === 1 ? 'selected-line' : ''}}">{{line2}}</text>
      <text ink:if="{{rowCount > 2}}" class="body-line {{listRow === 2 ? 'selected-line' : ''}}">{{line3}}</text>
      <text ink:if="{{rowCount > 3}}" class="body-line {{listRow === 3 ? 'selected-line' : ''}}">{{line4}}</text>
      <text ink:if="{{rowCount > 4}}" class="body-line {{listRow === 4 ? 'selected-line' : ''}}">{{line5}}</text>
      <text ink:if="{{rowCount > 5}}" class="body-line {{listRow === 5 ? 'selected-line' : ''}}">{{line6}}</text>
      <text ink:if="{{rowCount > 6}}" class="body-line {{listRow === 6 ? 'selected-line' : ''}}">{{line7}}</text>
      <text ink:if="{{rowCount > 7}}" class="body-line {{listRow === 7 ? 'selected-line' : ''}}">{{line8}}</text>
      <text ink:if="{{rowCount > 8}}" class="body-line {{listRow === 8 ? 'selected-line' : ''}}">{{line9}}</text>
      <text ink:if="{{rowCount > 9}}" class="body-line {{listRow === 9 ? 'selected-line' : ''}}">{{line10}}</text>
      <text ink:if="{{rowCount > 10}}" class="body-line {{listRow === 10 ? 'selected-line' : ''}}">{{line11}}</text>
      <text ink:if="{{rowCount > 11}}" class="body-line {{listRow === 11 ? 'selected-line' : ''}}">{{line12}}</text>
      <text ink:if="{{rowCount > 12}}" class="body-line {{listRow === 12 ? 'selected-line' : ''}}">{{line13}}</text>
      <text ink:if="{{rowCount > 13}}" class="body-line {{listRow === 13 ? 'selected-line' : ''}}">{{line14}}</text>
      <text ink:if="{{rowCount > 14}}" class="body-line {{listRow === 14 ? 'selected-line' : ''}}">{{line15}}</text>
      <text ink:if="{{rowCount > 15}}" class="body-line {{listRow === 15 ? 'selected-line' : ''}}">{{line16}}</text>
    </view>

    <view class="menu-stack" ink:if="{{mode === 'reading-menu' || mode === 'shelf-menu' || mode === 'notion-binding'}}">
      <text ink:if="{{mode === 'notion-binding'}}" class="mode-line">{{notionBound ? ('当前目标：' + (notionTargetTitle || '已绑定') + (notionPersistence === 'session' ? '（本次）' : '')) : '当前尚未绑定 Notion'}}</text>
      <view ink:if="{{menu0Label}}" class="menu-choice {{menu0Focused ? 'focused' : ''}}" catchtap="chooseMenu0"><text class="choice-label">{{menu0Label}}</text><text ink:if="{{menu0Right}}" class="choice-right">{{menu0Right}}</text></view>
      <view ink:if="{{menu1Label}}" class="menu-choice {{menu1Focused ? 'focused' : ''}}" catchtap="chooseMenu1"><text class="choice-label">{{menu1Label}}</text><text ink:if="{{menu1Right}}" class="choice-right">{{menu1Right}}</text></view>
      <view ink:if="{{menu2Label}}" class="menu-choice {{menu2Focused ? 'focused' : ''}}" catchtap="chooseMenu2"><text class="choice-label">{{menu2Label}}</text><text ink:if="{{menu2Right}}" class="choice-right">{{menu2Right}}</text></view>
      <view ink:if="{{menu3Label}}" class="menu-choice {{menu3Focused ? 'focused' : ''}}" catchtap="chooseMenu3"><text class="choice-label">{{menu3Label}}</text><text ink:if="{{menu3Right}}" class="choice-right">{{menu3Right}}</text></view>
      <view ink:if="{{menu4Label}}" class="menu-choice {{menu4Focused ? 'focused' : ''}}" catchtap="chooseMenu4"><text class="choice-label">{{menu4Label}}</text><text ink:if="{{menu4Right}}" class="choice-right">{{menu4Right}}</text></view>
      <view ink:if="{{menu5Label}}" class="menu-choice {{menu5Focused ? 'focused' : ''}}" catchtap="chooseMenu5"><text class="choice-label">{{menu5Label}}</text><text ink:if="{{menu5Right}}" class="choice-right">{{menu5Right}}</text></view>
    </view>

    <view class="clip-overlay" ink:if="{{mode === 'clip-confirm' || mode === 'clip-saving' || mode === 'clip-error'}}">
      <view class="clip-dialog" ink:if="{{mode === 'clip-confirm'}}">
        <text class="clip-dialog-title">确认摘录到 Notion</text>
        <text class="clip-dialog-meta">{{clipSummary}}{{notionTargetTitle ? (' → ' + notionTargetTitle) : ''}}</text>
        <view class="clip-actions">
          <view class="clip-btn {{clipConfirmIndex === 0 ? 'focused' : ''}}" catchtap="confirmClipSave"><text class="clip-btn-label {{clipConfirmIndex === 0 ? 'clip-btn-label-focused' : ''}}">确认提交</text></view>
          <view class="clip-btn {{clipConfirmIndex === 1 ? 'focused' : ''}}" catchtap="continueClipSelect"><text class="clip-btn-label {{clipConfirmIndex === 1 ? 'clip-btn-label-focused' : ''}}">继续选节</text></view>
          <view class="clip-btn {{clipConfirmIndex === 2 ? 'focused' : ''}}" catchtap="cancelClipSelect"><text class="clip-btn-label {{clipConfirmIndex === 2 ? 'clip-btn-label-focused' : ''}}">取消</text></view>
        </view>
      </view>
      <view class="clip-dialog" ink:if="{{mode === 'clip-saving'}}">
        <text class="clip-dialog-title">正在保存到 Notion…</text>
        <text class="clip-dialog-meta">{{clipSummary}}</text>
        <text class="clip-dialog-hint">双击：取消返回</text>
      </view>
      <view class="clip-dialog" ink:if="{{mode === 'clip-error'}}">
        <text class="clip-dialog-title">摘录未完成</text>
        <text class="clip-dialog-err">{{notice}}</text>
        <text class="clip-dialog-hint">单击重试 · 双击返回选节</text>
      </view>
    </view>

    <view class="mode-body pairing-body" ink:if="{{mode === 'notion-pairing'}}">
      <text ink:if="{{pairingCode}}" class="pairing-code">{{pairingCode}}</text>
      <text ink:if="{{pairingCode}}" class="mode-line">请在 PC/手机 DocHub 输入短码并选定页面</text>
      <text ink:if="{{pairingStatus}}" class="mode-line">{{pairingStatus}}</text>
      <text ink:if="{{pairingError}}" class="message">{{pairingError}}</text>
      <text class="mode-line">{{pairingError ? '单击重新获取短码 · 双击返回' : '双击取消返回'}}</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'viewport-height' || mode === 'viewport-position'}}">
      <text class="mode-line">{{line1}}</text>
      <text class="mode-line">{{line2}}</text>
      <text class="mode-line">{{line3}}</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'history-empty'}}">
      <text class="mode-line">暂无阅读历史</text>
      <text class="mode-line">双击返回小说书架</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'shelf-empty'}}">
      <text class="mode-line">书架暂无小说</text>
      <text class="mode-line">请先按 DATA_AGENT.md 导入书籍</text>
      <text class="mode-line">单击打开菜单 · 双击退出</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'translate-loading'}}">
      <text class="mode-line">正在请求 Gemini Flash 翻译…</text>
      <text class="mode-line">双击：取消返回选句</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'translate-error'}}">
      <text class="message">{{notice}}</text>
      <text class="mode-line">单击重试 · 双击返回选句</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'loading'}}">
      <text class="mode-line">正在读取小说…</text>
      <text class="mode-line">双击：返回</text>
    </view>

    <view class="mode-body" ink:if="{{mode === 'error'}}">
      <text class="message">{{notice}}</text>
      <text class="mode-line">单击重试 · 滑动或双击返回</text>
    </view>
  </view>
</template>

<style>
.card {
  position: relative;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px 20px;
  color: #40ff5e;
  background-color: #000000;
}
.card.viewport-editing { border: 1px solid #40ff5e; }
.header {
  width: 100%;
  height: 24px;
  flex-shrink: 0;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.title, .section { font-size: 14px; line-height: 20px; white-space: nowrap; }
.title { flex-shrink: 1; overflow: hidden; }
.section { text-align: right; flex-shrink: 0; }
.body, .lines, .mode-body {
  width: 100%;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.body-line {
  display: block;
  height: 28px;
  flex-shrink: 0;
  font-size: 20px;
  line-height: 28px;
  white-space: pre;
  overflow: hidden;
}
.body-line-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  height: 28px;
  flex-shrink: 0;
  width: 100%;
  overflow: hidden;
}
.body-seg { font-size: 20px; line-height: 28px; height: 28px; white-space: pre; flex-shrink: 0; }
.highlighted-text, .selected-line { color: #000000; background-color: #40ff5e; }
.menu-stack { display: flex; flex-direction: column; gap: 6px; justify-content: center; flex: 1; width: 100%; }
.menu-choice {
  width: 100%;
  height: 34px;
  box-sizing: border-box;
  flex-shrink: 0;
  border: 1px solid #40ff5e;
  border-radius: 4px;
  padding: 5px 10px;
  color: #40ff5e;
  background-color: #000000;
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
}
.choice-label, .choice-right { font-size: 16px; line-height: 22px; white-space: nowrap; }
.mode-line { display: block; height: 24px; flex-shrink: 0; font-size: 18px; line-height: 24px; }
.message { display: block; height: 48px; flex-shrink: 0; font-size: 18px; line-height: 24px; overflow: hidden; }
.pairing-body { justify-content: center; gap: 6px; }
.pairing-code {
  display: block;
  height: 44px;
  flex-shrink: 0;
  font-size: 32px;
  line-height: 44px;
  text-align: center;
  letter-spacing: 4px;
  color: #000000;
  background-color: #40ff5e;
  border-radius: 6px;
}
.clip-overlay {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding: 12px 24px;
  box-sizing: border-box;
}
.clip-dialog {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  background-color: #000000;
  border: 2px solid #40ff5e;
  border-radius: 8px;
}
.clip-dialog-title { display: block; height: 22px; font-size: 16px; line-height: 22px; white-space: nowrap; overflow: hidden; }
.clip-dialog-meta, .clip-dialog-hint { display: block; height: 20px; font-size: 14px; line-height: 20px; white-space: nowrap; overflow: hidden; }
.clip-dialog-err { display: block; height: 40px; font-size: 14px; line-height: 20px; overflow: hidden; }
.clip-actions { width: 100%; height: 34px; display: flex; flex-direction: row; gap: 8px; }
.clip-btn {
  flex: 1;
  height: 34px;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  border: 1px solid #40ff5e;
  border-radius: 4px;
  color: #40ff5e;
  background-color: #000000;
}
.clip-btn-label { font-size: 15px; line-height: 20px; white-space: nowrap; color: #40ff5e; }
.clip-btn-label-focused { color: #000000; }
.focused { color: #000000; background-color: #40ff5e; }
</style>
