interface Roll {
  value: number;
  time: string;
}

@Entry
@Component
struct Index {
  @State value: number = 0;
  @State rolls: Roll[] = [];
  @State diceScale: number = 1;
  @State rolling: boolean = false;

  private now(): string {
    let d = new Date();
    let p = (n: number): string => (n < 10 ? '0' + n : '' + n);
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  private shake(): void {
    if (this.rolling) {
      return;
    }
    this.rolling = true;
    let count = 0;
    const tick = (): void => {
      count++;
      this.value = Math.floor(Math.random() * 6) + 1;
      this.diceScale = count % 2 === 0 ? 1.12 : 0.94;
      if (count < 8) {
        setTimeout(tick, 90);
      } else {
        this.diceScale = 1;
        this.rolling = false;
        this.rolls.unshift({ value: this.value, time: this.now() });
        if (this.rolls.length > 12) {
          this.rolls.pop();
        }
      }
    };
    tick();
  }

  private face(v: number): string {
    const faces: string[] = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
    return v >= 1 && v <= 6 ? faces[v - 1] : '';
  }

  build() {
    Column({ space: 18 }) {
      Column({ space: 4 }) {
        Text('轻摇骰子')
          .fontSize(26)
          .fontWeight(FontWeight.Bold)
          .fontColor('#F1F3F5')
        Text('私人应用工厂 · 第一个自产应用')
          .fontSize(13)
          .fontColor('#8A93A5')
      }
      .width('100%')
      .margin({ top: 36, bottom: 6 })

      Column() {
        if (this.value === 0) {
          Text('🎲')
            .fontSize(96)
        } else {
          Text(this.face(this.value))
            .fontSize(120)
            .fontColor(this.value >= 5 ? '#FFD166' : '#F1F3F5')
        }
      }
      .width(220)
      .height(220)
      .borderRadius(36)
      .backgroundColor('#171C26')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .scale({ x: this.diceScale, y: this.diceScale })
      .shadow({ radius: 24, color: 'rgba(61,126,255,0.18)', offsetY: 8 })

      Button('摇一摇')
        .width('70%')
        .height(50)
        .fontSize(17)
        .fontWeight(FontWeight.Medium)
        .backgroundColor('#3D7EFF')
        .onClick(() => this.shake())

      if (this.rolls.length > 0) {
        Column({ space: 2 }) {
          ForEach(this.rolls, (item: Roll) => {
            Row() {
              Text(this.face(item.value))
                .fontSize(18)
              Blank()
              Text(`${item.value} 点`)
                .fontSize(13)
                .fontColor('#9FDDB9')
              Blank()
              Text(item.time)
                .fontSize(11)
                .fontColor('#5B6472')
                .fontFamily('monospace')
            }
            .width('100%')
            .padding({ top: 7, bottom: 7 })
          }, (item: Roll) => item.time)
        }
        .padding(14)
        .borderRadius(14)
        .backgroundColor('#12161F')
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }

      Blank()
    }
    .padding(20)
    .width('100%')
    .height('100%')
    .backgroundColor('#0D1117')
    .alignItems(HorizontalAlign.Center)
  }
}