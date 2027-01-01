from pathlib import Path
import json, os, sys, shutil, subprocess, textwrap
from manim import *

params=Path(sys.argv[1])
output=Path(sys.argv[2])
spec=json.loads(params.read_text(encoding="utf-8"))
duration=int(spec["duration"])
lines=spec["lines"]
palette={"reflection":("#101F30","#F4F0E6","#3B817D"),"gold":("#0B0F19","#F9ECD2","#D9B36D"),"brandex":("#281043","#FFFFFF","#F57B25")}
bg,fg,accent=palette[spec["theme"]]
def fit(text, size, maxw=3.65, maxh=2.4):
    wrapped="\n".join(textwrap.fill(part, width=25, break_long_words=True) for part in text.splitlines())
    t=Text(wrapped, font="Arial", font_size=size, color=fg, weight=BOLD, line_spacing=0.9)
    if t.width>maxw: t.scale_to_fit_width(maxw)
    if t.height>maxh: t.scale_to_fit_height(maxh)
    return t
class LocalReel(Scene):
    def construct(self):
        self.camera.background_color=bg
        outer=RoundedRectangle(width=4.10,height=7.15,corner_radius=.18,stroke_color=accent,stroke_width=2)
        top=Text(spec["brand"],font="Arial",font_size=20,color=accent,weight=BOLD)
        if top.width>3.6: top.scale_to_fit_width(3.6)
        top.move_to(UP*3.12)
        self.add(outer,top)
        if spec.get("image"):
            photo=ImageMobject(spec["image"])
            photo.scale_to_fit_width(2.7)
            if photo.height>1.5: photo.scale_to_fit_height(1.5)
            photo.move_to(DOWN*1.95)
            self.add(photo)
        title=fit(spec["title"],51).move_to(UP*.45)
        rule=Line(LEFT*1.1,RIGHT*1.1,color=accent,stroke_width=4).next_to(title,DOWN,buff=.35)
        seq=[VGroup(title,rule)]
        for idx,line in enumerate(lines):
            number=Text(f"{idx+1:02d}",font="Arial",font_size=25,color=accent,weight=BOLD).move_to(UP*1.8)
            body=fit(line,50).move_to(UP*.2)
            linebar=Line(LEFT*.75,RIGHT*.75,color=accent,stroke_width=4).next_to(body,DOWN,buff=.4)
            seq.append(VGroup(number,body,linebar))
        footer=Text("•  REFLECTION  •" if spec["theme"]=="reflection" else "•  CREATOR STUDIO  •",font="Arial",font_size=17,color=accent)
        footer.move_to(DOWN*3.15)
        self.add(footer)
        frames=duration*30; n=len(seq); base=frames//n; remainder=frames%n
        for i,group in enumerate(seq):
            seconds=(base+(1 if i<remainder else 0))/30
            transition=min(.4,round(seconds*.11*30)/30)
            self.play(FadeIn(group,shift=UP*.12),run_time=transition)
            self.wait(seconds-2*transition)
            self.play(FadeOut(group,shift=UP*.1),run_time=transition)
media=str(output.parent/"manim")
with tempconfig({"pixel_width":1080,"pixel_height":1920,"frame_width":4.5,"frame_height":8.0,"frame_rate":30,"media_dir":media,"output_file":"render","disable_caching":True,"write_to_movie":True,"preview":False,"verbosity":"WARNING"}):
    sc=LocalReel()
    sc.render()
    video=Path(sc.renderer.file_writer.movie_file_path)
ffmpeg=os.environ.get("STUDIO_FFMPEG") or shutil.which("ffmpeg")
if not ffmpeg: raise RuntimeError("FFmpeg is not installed")
audio_args=["-i",spec["audio"]] if spec.get("audio") else ["-f","lavfi","-i","anullsrc=r=48000:cl=stereo"]
subprocess.run([ffmpeg,"-hide_banner","-loglevel","error","-y","-i",str(video),*audio_args,"-map","0:v:0","-map","1:a:0","-af","apad","-c:v","copy","-c:a","aac","-t",str(duration),"-movflags","+faststart",str(output)],check=True)
print(f"READY {output.stat().st_size}",flush=True)

