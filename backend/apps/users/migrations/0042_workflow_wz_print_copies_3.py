from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("users", "0041_workflow_wz_print_settings"),
    ]

    operations = [
        migrations.AlterField(
            model_name="companyworkflowsettings",
            name="wz_print_copies",
            field=models.PositiveSmallIntegerField(
                default=1,
                choices=[
                    (1, "1 WZ na stronie A4"),
                    (2, "2 WZ na stronie A4 (jedna nad drugą)"),
                    (3, "3 WZ na stronie A4 (pasy poziome ~10cm)"),
                ],
                help_text="How many WZ copies to print per A4 page (1, 2, or 3).",
            ),
        ),
    ]
