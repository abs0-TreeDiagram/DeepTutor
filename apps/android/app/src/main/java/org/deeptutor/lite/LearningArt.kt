package org.deeptutor.lite

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.unit.dp
import kotlin.math.sin

@Composable
internal fun RailGlyph(section: Section) {
    val ink=LocalContentColor.current
    Canvas(Modifier.size(24.dp)) {
        scale(size.width/24f,size.height/24f,pivot=Offset.Zero) {
            val line=Stroke(width=1.8f,cap=StrokeCap.Round,join=StrokeJoin.Round)
            fun segment(x:Float,y:Float,x2:Float,y2:Float) =
                drawLine(ink,Offset(x,y),Offset(x2,y2),1.75f,StrokeCap.Round)
            when(section) {
                Section.Chat -> {
                    drawPath(Path().apply {
                        moveTo(6f,3.5f); lineTo(18f,3.5f); quadraticTo(21f,3.5f,21f,6.5f)
                        lineTo(21f,14f); quadraticTo(21f,17f,18f,17f); lineTo(10f,17f)
                        lineTo(4.5f,21f); lineTo(4.5f,16.5f); quadraticTo(3f,16f,3f,14f)
                        lineTo(3f,6.5f); quadraticTo(3f,3.5f,6f,3.5f); close()
                    },ink,style=line)
                    for(x in listOf(8f,12f,16f)) drawCircle(ink,1f,Offset(x,10.5f))
                }
                Section.Library -> {
                    drawPath(Path().apply {
                        moveTo(2f,5f); quadraticTo(7f,3f,12f,6f); quadraticTo(17f,3f,22f,5f)
                        lineTo(22f,19f); quadraticTo(17f,17f,12f,20f); quadraticTo(7f,17f,2f,19f); close()
                    },ink,style=line)
                    segment(12f,6f,12f,20f)
                }
                Section.Mastery -> {
                    drawPath(Path().apply {
                        moveTo(7f,19f); lineTo(16f,19f)
                        cubicTo(22f,19f,22f,12f,16f,12f); lineTo(8f,12f)
                        cubicTo(2f,12f,2f,5f,8f,5f); lineTo(17f,5f)
                    },ink,style=line)
                    drawCircle(ink,2.4f,Offset(5f,19f))
                    segment(16f,2f,19f,5f); segment(19f,5f,16f,8f)
                }
                Section.Memory -> {
                    drawRoundRect(ink,Offset(4f,3f),Size(16f,18f),CornerRadius(3f,3f),style=line)
                    segment(8f,3f,8f,21f)
                    segment(12f,8f,16f,8f); segment(12f,12f,15f,12f)
                }
                Section.Settings -> {
                    for(i in 0..2) {
                        val y=5f+i*7f
                        val x=if(i==1) 8f else 16f
                        segment(3f,y,x-2.6f,y); segment(x+2.6f,y,21f,y)
                        drawCircle(ink,2.35f,Offset(x,y),style=line)
                    }
                }
            }
        }
    }
}

/** A sampled saddle surface in orthographic projection. */
@Composable
internal fun LearningArt() {
    val ink = MaterialTheme.colorScheme.primary
    val dot = Color(0xFFE39940)
    Canvas(Modifier.size(222.dp,128.dp)) {
        fun project(u:Float,v:Float): Offset = Offset(
            size.width*(0.5f+0.32f*u+0.145f*v),
            size.height*(0.56f+0.09f*u-0.18f*v+0.24f*(u*u-v*v)+0.06f*sin(3*u)))
        fun mesh(fixed:Float, cross:Boolean): Path = Path().apply {
            for(i in 0..60) {
                val t=i/30f-1f
                val p=if(cross) project(fixed,t) else project(t,fixed)
                if(i==0) moveTo(p.x,p.y) else lineTo(p.x,p.y)
            }
        }
        for(i in -8..8) {
            val at=i/8f
            drawPath(mesh(at,true),ink.copy(alpha=0.38f),style=Stroke(0.85.dp.toPx()))
            drawPath(mesh(at,false),ink.copy(alpha=if(i==0) 1f else 0.56f),style=Stroke(if(i==0) 1.7.dp.toPx() else 0.85.dp.toPx()))
        }
        val point=project(0.5f,0f)
        drawCircle(dot.copy(alpha=0.2f),10.dp.toPx(),point)
        drawCircle(dot,4.7.dp.toPx(),point)
    }
}
